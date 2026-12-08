package com.openmercato.cezar.mobile.shell.relay;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.nio.file.Files;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/** The proxy over a real socket and a real session, with an in-memory cezar on the far side. */
public class LoopbackProxyTest {
    /** Decrypts what the session sends and hands each frame to `handler`, on one thread like the real peer. */
    private final class Peer {
        final NoiseCipher receive;
        final NoiseCipher send;
        final ExecutorService thread = Executors.newSingleThreadExecutor();
        final Map<Integer, ByteArrayOutputStream> bodies = new ConcurrentHashMap<>();
        final LinkedBlockingQueue<TunnelFrame> opened = new LinkedBlockingQueue<>();
        final LinkedBlockingQueue<Integer> ended = new LinkedBlockingQueue<>();
        final LinkedBlockingQueue<TunnelFrame> resets = new LinkedBlockingQueue<>();
        volatile int dataBytes;
        volatile int credit = -1;
        /** A frame this answers true for fails on the wire, as a socket that dies under it would. */
        volatile java.util.function.Predicate<TunnelFrame> breaks = frame -> false;

        Peer(NoiseCipher receive, NoiseCipher send) {
            this.receive = receive;
            this.send = send;
        }

        /** Decrypted here: the session calls it under its lock, so nonce order holds. */
        void onWire(byte[] ciphertext) throws IOException {
            TunnelFrame frame;
            try {
                frame = TunnelFrame.parse(TunnelRecord.unpad(receive.decrypt(ciphertext)));
            } catch (Exception e) {
                throw new AssertionError(e);
            }
            if (breaks.test(frame)) throw new IOException("the wire broke");
            thread.execute(() -> handle(frame));
        }

        void handle(TunnelFrame frame) {
            switch (frame.type) {
                case TunnelFrame.OPEN:
                    bodies.put(frame.stream, new ByteArrayOutputStream());
                    opened.add(frame);
                    break;
                case TunnelFrame.DATA:
                    bodies.get(frame.stream).write(frame.data, 0, frame.data.length);
                    dataBytes += frame.data.length;
                    if (credit != 0) reply(TunnelFrame.window(frame.stream, frame.data.length));
                    break;
                case TunnelFrame.END:
                    ended.add(frame.stream);
                    break;
                case TunnelFrame.RESET:
                    resets.add(frame);
                    break;
                default:
                    break;
            }
        }

        /** Two threads reply here, and the real link receives on one: nonce order must hold. */
        synchronized void reply(byte[] content) {
            session.receive(send.encrypt(TunnelRecord.pad(content)));
        }

        void head(int stream, int status, String... pairs) {
            List<TunnelFrame.Header> headers = new ArrayList<>();
            for (int i = 0; i < pairs.length; i += 2) headers.add(new TunnelFrame.Header(pairs[i], pairs[i + 1]));
            reply(TunnelFrame.head(stream, status, headers));
        }

        void data(int stream, byte[] bytes) {
            reply(TunnelFrame.data(stream, bytes, 0, bytes.length));
        }
    }

    private TunnelSession session;
    private Peer peer;
    private LoopbackProxy proxy;
    private volatile boolean sessionUp = true;
    private final List<Socket> sockets = new ArrayList<>();

    @Before
    public void build() throws Exception {
        byte[] toCezar = RelayCrypto.random(32);
        byte[] toPhone = RelayCrypto.random(32);
        peer = new Peer(new NoiseCipher(toCezar), new NoiseCipher(toPhone));
        session = new TunnelSession(peer::onWire, new NoiseHandshake.Keys(new NoiseCipher(toCezar), new NoiseCipher(toPhone)), 65552, code -> { }, System::currentTimeMillis);
        session.start();
        proxy = new LoopbackProxy(() -> sessionUp ? session : null, "CezarMobile/0.1.0 (android)");
        // As before the bundle cache: no session answers at once. The wait has its own test.
        proxy.setSessionWait(0);
        proxy.open(0);
    }

    @After
    public void stop() throws IOException {
        proxy.close();
        for (Socket socket : sockets) socket.close();
    }

    private Socket connect() throws IOException {
        Socket socket = new Socket(InetAddress.getByName("127.0.0.1"), proxy.port());
        socket.setSoTimeout(5000);
        sockets.add(socket);
        return socket;
    }

    private String gated(String method, String target, String extra) {
        return method + " " + target + " HTTP/1.1\r\nHost: 127.0.0.1:" + proxy.port() + "\r\nCookie: " + LoopbackProxy.COOKIE + "=" + proxy.cookieValue() + "\r\n" + extra + "\r\n";
    }

    private static void send(Socket socket, String text) throws IOException {
        socket.getOutputStream().write(text.getBytes(StandardCharsets.ISO_8859_1));
        socket.getOutputStream().flush();
    }

    private static String readHead(InputStream in) throws IOException {
        StringBuilder out = new StringBuilder();
        while (!out.toString().endsWith("\r\n\r\n")) {
            int b = in.read();
            if (b == -1) break;
            out.append((char) b);
        }
        return out.toString();
    }

    private void refused(String request, String status) throws Exception {
        Socket socket = connect();
        send(socket, request);
        assertTrue(request, readHead(socket.getInputStream()).startsWith("HTTP/1.1 " + status));
        assertNull("nothing enters the tunnel", peer.opened.poll(100, TimeUnit.MILLISECONDS));
    }

    @Test
    public void theGateRefusesBeforeTheTunnel() throws Exception {
        String host = "Host: 127.0.0.1:" + proxy.port() + "\r\n";
        String cookie = "Cookie: " + LoopbackProxy.COOKIE + "=" + proxy.cookieValue() + "\r\n";
        refused("GET / HTTP/1.1\r\n" + host + "\r\n", "403");
        refused("GET / HTTP/1.1\r\n" + host + "Cookie: " + LoopbackProxy.COOKIE + "=wrong\r\n\r\n", "403");
        refused("GET / HTTP/1.1\r\nHost: localhost:" + proxy.port() + "\r\n" + cookie + "\r\n", "403");
        refused("GET / HTTP/1.1\r\nHost: evil.example\r\n" + cookie + "\r\n", "403");
        refused("GET / HTTP/1.1\r\n" + cookie + "\r\n", "403");
        refused(gated("POST", "/x", "Origin: http://127.0.0.1:1\r\n"), "403");
        refused(gated("POST", "/x", "Origin: null\r\n"), "403");
        refused(gated("GET", "/x", "Sec-Fetch-Site: same-site\r\n"), "403");
        refused(gated("GET", "/x", "Sec-Fetch-Site: cross-site\r\n"), "403");
        refused(gated("GET", "/x", "Upgrade: websocket\r\nConnection: Upgrade\r\n"), "400");
        refused(gated("CONNECT", "/x", ""), "405");
        refused(gated("GET", "http://evil/x", ""), "400");
        refused(gated("GET", "//evil/x", ""), "400");
        refused(gated("GET", "/\\evil/x", ""), "400");
    }

    @Test
    public void malformedRequestsAreRefused() throws Exception {
        refused("GET / HTTP/1.1\nHost: x\n\n", "400");
        refused(gated("POST", "/x", "Content-Length: 1\r\nTransfer-Encoding: chunked\r\n"), "400");
        refused(gated("POST", "/x", "Content-Length: 1\r\nContent-Length: 2\r\n"), "400");
        refused(gated("GET", "/" + new String(new char[9000]).replace('\0', 'a'), ""), "431");
        refused(gated("GET", "/x", new String(new char[256]).replace('\0', 'a') + ": v\r\n"), "431");
    }

    @Test
    public void theLongestHeaderNameTheWireCanCarryRoundTrips() throws Exception {
        String name = new String(new char[255]).replace('\0', 'a');
        send(connect(), gated("GET", "/x", name + ": v\r\n"));
        TunnelFrame opened = peer.opened.poll(2, TimeUnit.SECONDS);
        assertEquals(name, opened.headers.get(0).name);
        assertEquals("v", opened.headers.get(0).value);
    }

    @Test
    public void idleSocketsWithNoCookieCannotStarveTheWebview() throws Exception {
        for (int i = 0; i < 64; i++) connect();
        Socket held = connect();
        send(held, gated("GET", "/x", ""));
        TunnelFrame opened = peer.opened.poll(2, TimeUnit.SECONDS);
        assertNotNull("the 65th connection reached the tunnel", opened);
        peer.head(opened.stream, 204);
        assertTrue(readHead(held.getInputStream()).startsWith("HTTP/1.1 204"));
    }

    @Test
    public void everyAnswerKeepsThePageOffOtherLoopbackPorts() throws Exception {
        Socket socket = connect();
        send(socket, gated("GET", "/x", ""));
        TunnelFrame opened = peer.opened.poll(2, TimeUnit.SECONDS);
        peer.head(opened.stream, 200, "content-length", "0", "content-security-policy", "default-src 'none'");
        String head = readHead(socket.getInputStream());
        assertTrue(head, head.contains("content-security-policy: connect-src 'self'\r\n"));
        assertTrue("the server's own policy still applies", head.contains("content-security-policy: default-src 'none'\r\n"));
    }

    @Test
    public void anArtifactPageMayLoadItsRelativeImagesFromThisOrigin() throws Exception {
        Socket socket = connect();
        send(socket, gated("GET", "/api/v1/p/rome/runs/r1/artifacts/report.html", ""));
        TunnelFrame opened = peer.opened.poll(2, TimeUnit.SECONDS);
        String base = "/api/v1/p/rome/runs/r1/artifacts/";
        peer.head(opened.stream, 200, "content-length", "0", "content-type", "text/html; charset=utf-8",
                "content-security-policy", "default-src 'none'; img-src data: blob: http://relay.invalid" + base + "; media-src http://relay.invalid" + base,
                "x-relay", "http://relay.invalid/kept");
        String head = readHead(socket.getInputStream());
        String own = "http://127.0.0.1:" + proxy.port();
        assertTrue(head, head.contains("img-src data: blob: " + own + base + "; media-src " + own + base + "\r\n"));
        assertFalse(head, head.contains("content-security-policy: default-src 'none'; img-src data: blob: http://relay.invalid"));
        assertTrue("only a policy is rewritten", head.contains("x-relay: http://relay.invalid/kept\r\n"));
    }

    /** What Blink sends for an `<img>` in a sandboxed artifact: cross-site, no-cors, no cookie, no Origin. */
    private String media(String method, String target, String dest, String extra) {
        return method + " " + target + " HTTP/1.1\r\nHost: 127.0.0.1:" + proxy.port() + "\r\nSec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: no-cors\r\nSec-Fetch-Dest: " + dest + "\r\n" + extra + "\r\n";
    }

    private void forwarded(String request) throws Exception {
        Socket socket = connect();
        send(socket, request);
        TunnelFrame open = peer.opened.poll(2, TimeUnit.SECONDS);
        assertNotNull(request, open);
        for (TunnelFrame.Header header : open.headers) assertNotEquals("never forwards the cookie", "cookie", header.name);
        socket.close();
    }

    @Test
    public void anArtifactsMediaLoadsWithoutTheCookie() throws Exception {
        forwarded(media("GET", "/api/v1/p/rome/runs/r1/artifacts/chart.png", "image", ""));
        forwarded(media("GET", "/api/v1/runs/r1/artifacts/shots/a.webp", "image", "Accept: image/*\r\n"));
        forwarded(media("HEAD", "/api/v1/p/rome/runs/r1/artifacts/clip.mp4?raw=1", "video", "Range: bytes=0-\r\n"));
        forwarded(media("GET", "/api/v1/p/rome/runs/r1/artifacts/a%20b.mp3", "audio", ""));
        // WebKit: the same shape, and it does send the cookie and a Referer.
        forwarded(media("GET", "/api/v1/p/rome/runs/r1/artifacts/chart.png", "image",
                "Cookie: " + LoopbackProxy.COOKIE + "=" + proxy.cookieValue() + "\r\nReferer: http://127.0.0.1:" + proxy.port() + "/api/v1/p/rome/runs/r1/artifacts/report.html\r\n"));
    }

    @Test
    public void everythingElseWithoutTheCookieIsStillRefused() throws Exception {
        String png = "/api/v1/p/rome/runs/r1/artifacts/chart.png";
        refused(media("POST", png, "image", "Content-Length: 0\r\n"), "403");
        refused(media("PUT", png, "image", ""), "403");
        refused(media("DELETE", png, "image", ""), "403");
        refused(media("GET", png, "image", "Content-Length: 1\r\n\r\nx"), "403");
        refused(media("GET", png, "image", "Transfer-Encoding: chunked\r\n"), "403");
        refused(media("GET", png, "image", "Origin: null\r\n"), "403");
        refused(media("GET", png, "document", ""), "403");
        refused(media("GET", png, "iframe", ""), "403");
        refused(media("GET", png, "script", ""), "403");
        refused(media("GET", png, "empty", ""), "403");
        refused(media("GET", png, "image", "Sec-Fetch-Dest: video\r\n"), "403");
        refused(media("GET", png, "image", "Sec-Fetch-Site: cross-site\r\n"), "403");
        refused("GET " + png + " HTTP/1.1\r\nHost: 127.0.0.1:" + proxy.port() + "\r\nSec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: cors\r\nSec-Fetch-Dest: image\r\n\r\n", "403");
        refused("GET " + png + " HTTP/1.1\r\nHost: 127.0.0.1:" + proxy.port() + "\r\nSec-Fetch-Site: same-site\r\nSec-Fetch-Mode: no-cors\r\nSec-Fetch-Dest: image\r\n\r\n", "403");
        refused("GET " + png + " HTTP/1.1\r\nHost: 127.0.0.1:" + proxy.port() + "\r\n\r\n", "403");
        refused("GET " + png + " HTTP/1.1\r\nHost: evil.example\r\nSec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: no-cors\r\nSec-Fetch-Dest: image\r\n\r\n", "403");
        for (String target : new String[] {
                "/api/v1/workspace/phones", "/api/v1/p/rome/runs/r1/events", "/api/v1/p/rome/runs/r1/artifacts",
                "/api/v1/p/rome/runs/r1/artifacts/", "/api/v1/p/rome/runs/r1/artifacts/a/b/c.png",
                "/api/v1/p/rome/runs/r1/artifacts/../../workspace/phones", "/api/v1/p/rome/runs/r1/artifacts/%2e%2e/x.png",
                "/api/v1/p/rome/runs/r1/artifacts/a%2fb.png", "/api/v1/p/rome/runs/r1/artifacts/a%5cb.png",
                "/api/v1/p/rome/runs/r1/artifacts/./x.png", "/api/v1/p/rome/runs/../artifacts/x.png", "/x/api/v1/runs/r1/artifacts/x.png",
                "/api/v1/runs/r1/artifacts/x.png#f", "/"}) {
            refused(media("GET", target, "image", ""), "403");
        }
    }

    @Test
    public void anArtifactsMediaNeedsALiveSession() throws Exception {
        sessionUp = false;
        Socket socket = connect();
        send(socket, media("GET", "/api/v1/p/rome/runs/r1/artifacts/chart.png", "image", ""));
        String head = readHead(socket.getInputStream());
        assertTrue(head, head.startsWith("HTTP/1.1 502"));
        assertNull(peer.opened.poll(100, TimeUnit.MILLISECONDS));
    }

    @Test
    public void headersAreDroppedAndTheUserAgentReplaced() throws Exception {
        Socket socket = connect();
        send(socket, gated("GET", "/api/x?y=1", "Origin: http://127.0.0.1:" + proxy.port() + "\r\nSec-Fetch-Site: same-origin\r\nSec-Fetch-Mode: cors\r\nAuthorization: Basic x\r\nX-Forwarded-For: 1.2.3.4\r\nX-Real-IP: 1.2.3.4\r\nForwarded: for=1\r\nX-Cezar-Runtime-Handoff: t\r\nUser-Agent: webview\r\nAccept: */*\r\n"));
        TunnelFrame open = peer.opened.poll(2, TimeUnit.SECONDS);
        assertEquals("GET", open.method);
        assertEquals("/api/x?y=1", open.target);
        List<String> seen = new ArrayList<>();
        for (TunnelFrame.Header header : open.headers) seen.add(header.name + "=" + header.value);
        assertEquals(Arrays.asList("accept=*/*", "user-agent=CezarMobile/0.1.0 (android)"), seen);
        assertEquals(Integer.valueOf(open.stream), peer.ended.poll(2, TimeUnit.SECONDS));
        peer.head(open.stream, 200, "content-length", "2", "set-cookie", "a=1", "www-authenticate", "Basic realm=x", "connection", "keep-alive");
        peer.data(open.stream, new byte[] {'o', 'k'});
        peer.reply(TunnelFrame.end(open.stream));
        String head = readHead(socket.getInputStream());
        assertTrue(head, head.startsWith("HTTP/1.1 200"));
        assertTrue(head, head.contains("content-length: 2"));
        assertFalse(head, head.contains("set-cookie"));
        assertFalse(head, head.contains("www-authenticate"));
        assertEquals('o', socket.getInputStream().read());
    }

    /** Approvals depend on this: a POST larger than one tunnel frame arrives whole, in order. */
    @Test
    public void aPostLargerThanOneFrameArrivesIntact() throws Exception {
        byte[] body = RelayCrypto.random(200000);
        Socket socket = connect();
        send(socket, gated("POST", "/api/approve", "Content-Type: application/octet-stream\r\nContent-Length: " + body.length + "\r\n"));
        socket.getOutputStream().write(body);
        socket.getOutputStream().flush();
        TunnelFrame open = peer.opened.poll(2, TimeUnit.SECONDS);
        assertEquals(Integer.valueOf(open.stream), peer.ended.poll(5, TimeUnit.SECONDS));
        assertArrayEquals(body, peer.bodies.get(open.stream).toByteArray());
        boolean kept = false;
        for (TunnelFrame.Header header : open.headers) kept |= header.name.equals("content-length") && header.value.equals("200000");
        assertTrue(kept);
    }

    @Test
    public void aChunkedBodyIsDecodedBeforeFraming() throws Exception {
        Socket socket = connect();
        send(socket, gated("POST", "/x", "Transfer-Encoding: chunked\r\n") + "5\r\nhello\r\n6;x=1\r\n world\r\n0\r\n\r\n");
        TunnelFrame open = peer.opened.poll(2, TimeUnit.SECONDS);
        assertEquals(Integer.valueOf(open.stream), peer.ended.poll(2, TimeUnit.SECONDS));
        assertEquals("hello world", peer.bodies.get(open.stream).toString("UTF-8"));
    }

    @Test
    public void aBodyShorterThanItsLengthIsResetAndNeverEnded() throws Exception {
        Socket socket = connect();
        send(socket, gated("POST", "/x", "Content-Length: 10\r\n") + "abc");
        TunnelFrame open = peer.opened.poll(2, TimeUnit.SECONDS);
        socket.shutdownOutput();
        TunnelFrame reset = peer.resets.poll(2, TimeUnit.SECONDS);
        assertEquals(TunnelFrame.RESET_BAD_REQUEST, reset.code);
        assertEquals(open.stream, reset.stream);
        assertNull(peer.ended.poll(100, TimeUnit.MILLISECONDS));
    }

    @Test
    public void uploadStopsAtTheWindow() throws Exception {
        peer.credit = 0;
        byte[] body = new byte[400000];
        Socket socket = connect();
        send(socket, gated("POST", "/x", "Content-Length: " + body.length + "\r\n"));
        Thread writer = new Thread(() -> {
            try {
                socket.getOutputStream().write(body);
            } catch (IOException e) {
                // closed at the end of the test
            }
        });
        writer.setDaemon(true);
        writer.start();
        TunnelFrame open = peer.opened.poll(2, TimeUnit.SECONDS);
        Thread.sleep(500);
        assertEquals(TunnelFrame.MAX_WINDOW, peer.dataBytes);
        peer.reply(TunnelFrame.window(open.stream, 1000));
        Thread.sleep(200);
        assertEquals(TunnelFrame.MAX_WINDOW + 1000, peer.dataBytes);
    }

    /** SSE: bytes reach the page as they arrive, with the stream still open. */
    @Test
    public void streamingResponsesAreNotBuffered() throws Exception {
        Socket socket = connect();
        send(socket, gated("GET", "/events", "Accept: text/event-stream\r\n"));
        TunnelFrame open = peer.opened.poll(2, TimeUnit.SECONDS);
        peer.head(open.stream, 200, "content-type", "text/event-stream");
        InputStream in = socket.getInputStream();
        String head = readHead(in);
        assertTrue(head, head.contains("transfer-encoding: chunked"));
        for (String event : new String[] {"data: 1\n\n", "data: 2\n\n"}) {
            peer.data(open.stream, event.getBytes(StandardCharsets.UTF_8));
            byte[] chunk = new byte[64];
            int count = in.read(chunk);
            assertTrue(new String(chunk, 0, count, StandardCharsets.UTF_8), new String(chunk, 0, count, StandardCharsets.UTF_8).contains(event));
        }
    }

    @Test
    public void creditFollowsTheConsumerSoAStalledPageStallsTheSender() throws Exception {
        Socket socket = connect();
        send(socket, gated("GET", "/big", ""));
        TunnelFrame open = peer.opened.poll(2, TimeUnit.SECONDS);
        peer.head(open.stream, 200);
        // Nothing reads the socket: past the window a sender is reset, never buffered without bound.
        // Linux auto-tunes loopback buffers to several MB, so send until the kernel is full too (64 MB cap).
        socket.setReceiveBufferSize(1024);
        for (int i = 0; i < 1100; i++) {
            if (peer.resets.peek() != null) break;
            peer.data(open.stream, new byte[60000]);
            Thread.sleep(5);
        }
        TunnelFrame reset = peer.resets.poll(3, TimeUnit.SECONDS);
        assertEquals(TunnelFrame.RESET_FLOW_CONTROL, reset.code);
    }

    @Test
    public void aResetBeforeHeadIs502AndTooManyStreamsIs503() throws Exception {
        Socket socket = connect();
        send(socket, gated("GET", "/a", ""));
        TunnelFrame open = peer.opened.poll(2, TimeUnit.SECONDS);
        peer.reply(TunnelFrame.reset(open.stream, TunnelFrame.RESET_INTERNAL));
        assertTrue(readHead(socket.getInputStream()).startsWith("HTTP/1.1 502"));
        Socket second = connect();
        send(second, gated("GET", "/b", ""));
        TunnelFrame next = peer.opened.poll(2, TimeUnit.SECONDS);
        peer.reply(TunnelFrame.reset(next.stream, TunnelFrame.RESET_TOO_MANY_STREAMS));
        String head = readHead(second.getInputStream());
        assertTrue(head, head.startsWith("HTTP/1.1 503"));
        assertTrue(head, head.contains("retry-after: 1"));
    }

    @Test
    public void aLostSessionBeforeHeadIs502AndAfterHeadAbortsTheRead() throws Exception {
        Socket waiting = connect();
        send(waiting, gated("POST", "/approve", "Content-Length: 0\r\n"));
        TunnelFrame open = peer.opened.poll(2, TimeUnit.SECONDS);
        Socket streaming = connect();
        send(streaming, gated("GET", "/events", ""));
        TunnelFrame events = peer.opened.poll(2, TimeUnit.SECONDS);
        assertNotEquals(open.stream, events.stream);
        peer.head(events.stream, 200, "content-type", "text/event-stream");
        InputStream in = streaming.getInputStream();
        readHead(in);
        session.end();
        assertTrue(readHead(waiting.getInputStream()).startsWith("HTTP/1.1 502"));
        assertEquals(-1, in.read());
        assertNull("a write is never retried", peer.opened.poll(200, TimeUnit.MILLISECONDS));
    }

    /** CI run 43829148527: the session ended while the request's END waited for the frame pacer. */
    @Test
    public void aSessionLostWhileTheRequestsEndIsInFlightIsStill502() throws Exception {
        proxy.setUnreachable(why(Unreachable.RELAY_UNREACHABLE, null));
        peer.breaks = frame -> frame.type == TunnelFrame.END;
        Socket socket = connect();
        send(socket, gated("POST", "/approve", "Content-Length: 0\r\n"));
        String head = readHead(socket.getInputStream());
        assertTrue(head, head.startsWith("HTTP/1.1 502") && head.contains("x-cezar-unreachable: relay-unreachable\r\n"));
        assertFalse("the broken wire ended the session", session.live());
    }

    /** Security review F5: bytes past content-length would read as a second response on a kept-alive socket. */
    @Test
    public void aBodyLongerThanItsContentLengthIsCutAndClosed() throws Exception {
        Socket socket = connect();
        socket.setSoTimeout(3000);
        send(socket, gated("GET", "/x", ""));
        TunnelFrame open = peer.opened.poll(2, TimeUnit.SECONDS);
        peer.head(open.stream, 200, "content-length", "2");
        peer.data(open.stream, "okHTTP/1.1 200 OK\r\ncontent-length: 4\r\n\r\nevil".getBytes(java.nio.charset.StandardCharsets.US_ASCII));
        peer.reply(TunnelFrame.end(open.stream));
        InputStream in = socket.getInputStream();
        assertTrue(readHead(in).startsWith("HTTP/1.1 200"));
        assertEquals('o', in.read());
        assertEquals('k', in.read());
        assertEquals(-1, in.read());
    }

    /** A complete early answer, such as a 413, survives the RESET that follows cezar's END (§ 13.2). */
    @Test
    public void aResetAfterEndDoesNotAbortACompleteResponse() throws Exception {
        Socket socket = connect();
        send(socket, gated("POST", "/x", "Content-Length: 5\r\n") + "abc");
        TunnelFrame open = peer.opened.poll(2, TimeUnit.SECONDS);
        peer.head(open.stream, 413, "content-length", "2");
        peer.data(open.stream, new byte[] {'n', 'o'});
        peer.reply(TunnelFrame.end(open.stream));
        peer.reply(TunnelFrame.reset(open.stream, TunnelFrame.RESET_CANCELLED));
        send(socket, "de");
        InputStream in = socket.getInputStream();
        String head = readHead(in);
        assertTrue(head, head.startsWith("HTTP/1.1 413"));
        assertEquals('n', in.read());
        assertEquals('o', in.read());
    }

    @Test
    public void noSessionIs502WithTheReasonAndTheComputersName() throws Exception {
        sessionUp = false;
        Socket bare = connect();
        send(bare, gated("GET", "/", ""));
        String plain = readHead(bare.getInputStream());
        assertTrue(plain, plain.startsWith("HTTP/1.1 502"));
        assertFalse("no reason without a source", plain.contains("x-cezar-unreachable"));
        proxy.setUnreachable(why(Unreachable.PEER_OFFLINE, "Studio Mac \u2713"));
        Socket socket = connect();
        send(socket, gated("GET", "/api/v1/health", ""));
        String head = readHead(socket.getInputStream());
        assertTrue(head, head.startsWith("HTTP/1.1 502"));
        assertTrue(head, head.contains("x-cezar-unreachable: peer-offline\r\n"));
        assertTrue(head, head.contains("x-cezar-computer: Studio%20Mac%20%E2%9C%93\r\n"));
    }

    @Test
    public void aLostSessionCarriesTheReasonAndCezarsOwnResetDoesNot() throws Exception {
        proxy.setUnreachable(why(Unreachable.RELAY_UNREACHABLE, null));
        Socket waiting = connect();
        send(waiting, gated("GET", "/a", ""));
        peer.opened.poll(2, TimeUnit.SECONDS);
        Socket refused = connect();
        send(refused, gated("GET", "/b", ""));
        TunnelFrame open = peer.opened.poll(2, TimeUnit.SECONDS);
        peer.reply(TunnelFrame.reset(open.stream, TunnelFrame.RESET_INTERNAL));
        String reset = readHead(refused.getInputStream());
        assertTrue(reset, reset.startsWith("HTTP/1.1 502") && !reset.contains("x-cezar-unreachable"));
        session.end();
        String lost = readHead(waiting.getInputStream());
        assertTrue(lost, lost.startsWith("HTTP/1.1 502") && lost.contains("x-cezar-unreachable: relay-unreachable\r\n"));
        assertFalse("no name, no header", lost.contains("x-cezar-computer"));
    }

    @Test
    public void theReasonFollowsTheRelayStatusAndTheNetwork() {
        assertEquals(Unreachable.PEER_OFFLINE, Unreachable.of(RelayStatus.Kind.CEZAR_OFFLINE, true));
        assertEquals(Unreachable.PEER_OFFLINE, Unreachable.of(RelayStatus.Kind.NOT_ANSWERING, true));
        assertEquals(Unreachable.RELAY_UNREACHABLE, Unreachable.of(RelayStatus.Kind.RELAY_DOWN, true));
        assertEquals(Unreachable.RELAY_UNREACHABLE, Unreachable.of(RelayStatus.Kind.CONNECTING, true));
        assertEquals(Unreachable.RELAY_UNREACHABLE, Unreachable.of(RelayStatus.Kind.READY, true));
        assertEquals(Unreachable.NETWORK_OFFLINE, Unreachable.of(RelayStatus.Kind.RELAY_DOWN, false));
        assertEquals(Unreachable.NETWORK_OFFLINE, Unreachable.of(RelayStatus.Kind.CEZAR_OFFLINE, false));
        for (RelayStatus.Kind kind : new RelayStatus.Kind[] {RelayStatus.Kind.TERMS_REQUIRED_DEVICE, RelayStatus.Kind.EMAIL_UNCONFIRMED,
                RelayStatus.Kind.ACCOUNT_REQUIRED, RelayStatus.Kind.SUSPENDED, RelayStatus.Kind.DEVICE_REMOVED}) {
            assertEquals(kind.toString(), Unreachable.ACCOUNT_BLOCKED, Unreachable.of(kind, false));
        }
        assertEquals("a%20b%2F%C5%BC", LoopbackProxy.percentEncoded("a b/\u017c"));
        assertEquals("x-cezar-unreachable: peer-offline\r\n", LoopbackProxy.unreachableHeaders(Unreachable.PEER_OFFLINE, ""));
    }

    private static LoopbackProxy.Why why(Unreachable reason, String computer) {
        return new LoopbackProxy.Why() {
            @Override
            public Unreachable reason() {
                return reason;
            }

            @Override
            public String computer() {
                return computer;
            }
        };
    }

    @Test
    public void inTheBackgroundThePortStaysBoundAndAnswers503() throws Exception {
        Socket streaming = connect();
        send(streaming, gated("GET", "/events", ""));
        TunnelFrame open = peer.opened.poll(2, TimeUnit.SECONDS);
        peer.head(open.stream, 200);
        InputStream in = streaming.getInputStream();
        readHead(in);
        proxy.setServing(false);
        assertEquals("live streams die", -1, in.read());
        Socket socket = connect();
        send(socket, gated("GET", "/", ""));
        assertTrue(readHead(socket.getInputStream()).startsWith("HTTP/1.1 503"));
        assertNull(peer.opened.poll(100, TimeUnit.MILLISECONDS));
        proxy.setServing(true);
        Socket back = connect();
        send(back, gated("GET", "/", ""));
        assertEquals("GET", peer.opened.poll(2, TimeUnit.SECONDS).method);
    }

    @Test
    public void aTakenPortGetsANewPortAndANewCookie() throws Exception {
        try (ServerSocket hostile = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
            LoopbackProxy second = new LoopbackProxy(() -> session, "ua");
            int port = second.open(hostile.getLocalPort());
            assertTrue(second.rebound());
            assertNotEquals(hostile.getLocalPort(), port);
            assertNotEquals(proxy.cookieValue(), second.cookieValue());
            second.close();
        }
    }

    @Test
    public void aFreeSavedPortIsKept() throws Exception {
        int port;
        try (ServerSocket probe = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
            port = probe.getLocalPort();
        }
        LoopbackProxy second = new LoopbackProxy(() -> session, "ua");
        assertEquals(port, second.open(port));
        assertFalse(second.rebound());
        second.close();
    }

    @Test
    public void headAndNoContentHaveNoBody() throws Exception {
        Socket socket = connect();
        send(socket, gated("HEAD", "/x", ""));
        TunnelFrame open = peer.opened.poll(2, TimeUnit.SECONDS);
        peer.head(open.stream, 200, "content-length", "100");
        peer.reply(TunnelFrame.end(open.stream));
        InputStream in = socket.getInputStream();
        assertTrue(readHead(in).contains("content-length: 100"));
        send(socket, gated("GET", "/y", ""));
        TunnelFrame next = peer.opened.poll(2, TimeUnit.SECONDS);
        peer.head(next.stream, 204);
        peer.reply(TunnelFrame.end(next.stream));
        String head = readHead(in);
        assertTrue(head, head.startsWith("HTTP/1.1 204"));
        assertFalse(head, head.contains("transfer-encoding"));
    }

    @Test
    public void aClientThatLeavesGivesItsStreamBack() throws Exception {
        Socket socket = connect();
        send(socket, gated("GET", "/events", ""));
        TunnelFrame open = peer.opened.poll(2, TimeUnit.SECONDS);
        peer.head(open.stream, 200);
        readHead(socket.getInputStream());
        socket.close();
        TunnelFrame reset = peer.resets.poll(4, TimeUnit.SECONDS);
        assertEquals(open.stream, reset.stream);
        assertEquals(TunnelFrame.RESET_CANCELLED, reset.code);
    }

    @Test
    public void aFrameForAStreamNeverOpenedEndsTheSession() {
        peer.reply(TunnelFrame.window(1, 1));
        assertFalse(session.live());
    }

    @Test
    public void thirtyThreeStreamsAreRefusedLocally() throws Exception {
        for (int i = 0; i < TunnelSession.MAX_STREAMS; i++) session.open("GET", "/" + i, Collections.<TunnelFrame.Header>emptyList());
        Socket socket = connect();
        send(socket, gated("GET", "/x", ""));
        assertTrue(readHead(socket.getInputStream()).startsWith("HTTP/1.1 503"));
    }

    @Test(expected = SocketTimeoutException.class)
    public void nothingAnswersAnUnfinishedHead() throws Exception {
        Socket socket = connect();
        socket.setSoTimeout(300);
        send(socket, "GET / HTTP/1.1\r\n");
        socket.getInputStream().read();
    }

    /** Its length is one byte in `OPEN`, so a longer name would corrupt the frame and drop the session. */
    @Test
    public void aHeaderNameThatCannotFitIsRefused() throws Exception {
        refused(gated("GET", "/x", "X".repeat(256) + ": 1\r\n"), "431");
        org.junit.Assert.assertThrows(IllegalArgumentException.class,
                () -> TunnelFrame.open(1, "GET", "/", java.util.List.of(new TunnelFrame.Header("X".repeat(256), "1"))));
    }

    private static byte[] readBody(InputStream in, int length) throws IOException {
        byte[] body = new byte[length];
        int read = 0;
        while (read < length) {
            int count = in.read(body, read, length - read);
            if (count == -1) break;
            read += count;
        }
        return Arrays.copyOf(body, read);
    }

    private static int contentLength(String head) {
        for (String line : head.split("\r\n")) if (line.toLowerCase().startsWith("content-length:")) return Integer.parseInt(line.substring(15).trim());
        return -1;
    }

    private LoopbackProxy cached(BundleCache cache) throws IOException {
        LoopbackProxy cachedProxy = new LoopbackProxy(() -> sessionUp ? session : null, "ua", cache);
        cachedProxy.setSessionWait(0);
        cachedProxy.open(0);
        return cachedProxy;
    }

    private Socket connect(LoopbackProxy to) throws IOException {
        Socket socket = new Socket(InetAddress.getByName("127.0.0.1"), to.port());
        socket.setSoTimeout(5000);
        sockets.add(socket);
        return socket;
    }

    private static String gated(LoopbackProxy to, String target, String extra) {
        return "GET " + target + " HTTP/1.1\r\nHost: 127.0.0.1:" + to.port() + "\r\nCookie: " + LoopbackProxy.COOKIE + "=" + to.cookieValue() + "\r\n" + extra + "\r\n";
    }

    private static final List<TunnelFrame.Header> IMMUTABLE = Arrays.asList(
            new TunnelFrame.Header("content-type", "text/javascript"), new TunnelFrame.Header("cache-control", "public, max-age=31536000, immutable"));

    @Test
    public void aCachedBundleFileIsServedWithNoSession() throws Exception {
        BundleCache cache = new BundleCache(Files.createTempDirectory("bundle").toFile(), 1 << 20);
        cache.put(BundleCache.Kind.ASSET, "/assets/app-1a2b.js", IMMUTABLE, "app()".getBytes(StandardCharsets.UTF_8));
        LoopbackProxy cachedProxy = cached(cache);
        try {
            sessionUp = false;
            Socket socket = connect(cachedProxy);
            send(socket, gated(cachedProxy, "/assets/app-1a2b.js", ""));
            String head = readHead(socket.getInputStream());
            assertTrue(head, head.startsWith("HTTP/1.1 200"));
            assertTrue("the same page policy as a tunnelled answer", head.contains("content-security-policy: connect-src 'self'"));
            assertEquals("app()", new String(readBody(socket.getInputStream(), contentLength(head)), StandardCharsets.UTF_8));
            assertNull("nothing enters the tunnel", peer.opened.poll(100, TimeUnit.MILLISECONDS));
        } finally {
            cachedProxy.close();
        }
    }

    @Test
    public void anImmutableBundleFileIsKeptButAnApiAnswerNever() throws Exception {
        BundleCache cache = new BundleCache(Files.createTempDirectory("bundle").toFile(), 1 << 20);
        LoopbackProxy cachedProxy = cached(cache);
        try {
            for (String target : new String[] {"/assets/app-9z.js", "/api/v1/workspace/managers"}) {
                Socket socket = connect(cachedProxy);
                send(socket, gated(cachedProxy, target, ""));
                TunnelFrame open = peer.opened.poll(2, TimeUnit.SECONDS);
                peer.reply(TunnelFrame.head(open.stream, 200, IMMUTABLE));
                peer.data(open.stream, "body".getBytes(StandardCharsets.UTF_8));
                peer.reply(TunnelFrame.end(open.stream));
                String head = readHead(socket.getInputStream());
                readBody(socket.getInputStream(), contentLength(head) < 0 ? 0 : contentLength(head));
                Thread.sleep(100);
            }
            assertNotNull(cache.get(BundleCache.Kind.ASSET, "/assets/app-9z.js"));
            assertEquals(BundleCache.Kind.NONE, BundleCache.kindOf("GET", "/api/v1/workspace/managers", "empty", "*/*"));
        } finally {
            cachedProxy.close();
        }
    }

    @Test
    public void theShellPaintsFromTheCacheAndANewerOneIsFetchedBehindIt() throws Exception {
        BundleCache cache = new BundleCache(Files.createTempDirectory("bundle").toFile(), 1 << 20);
        List<TunnelFrame.Header> shell = Arrays.asList(new TunnelFrame.Header("content-type", "text/html"), new TunnelFrame.Header("etag", "\"old\""));
        cache.put(BundleCache.Kind.SHELL, "/", shell, "<p>old</p>".getBytes(StandardCharsets.UTF_8));
        LoopbackProxy cachedProxy = cached(cache);
        AtomicInteger changed = new AtomicInteger();
        cachedProxy.setOnShellChanged(changed::incrementAndGet);
        try {
            Socket socket = connect(cachedProxy);
            send(socket, gated(cachedProxy, "/manager", "Sec-Fetch-Dest: document\r\n"));
            String head = readHead(socket.getInputStream());
            assertTrue(head, head.startsWith("HTTP/1.1 200"));
            assertEquals("<p>old</p>", new String(readBody(socket.getInputStream(), contentLength(head)), StandardCharsets.UTF_8));
            TunnelFrame check = peer.opened.poll(2, TimeUnit.SECONDS);
            assertEquals("/manager", check.target);
            String condition = null;
            for (TunnelFrame.Header header : check.headers) if (header.name.equals("if-none-match")) condition = header.value;
            assertEquals("\"old\"", condition);
            peer.reply(TunnelFrame.head(check.stream, 200, Arrays.asList(new TunnelFrame.Header("content-type", "text/html"), new TunnelFrame.Header("etag", "\"new\""))));
            peer.data(check.stream, "<p>new</p>".getBytes(StandardCharsets.UTF_8));
            peer.reply(TunnelFrame.end(check.stream));
            long deadline = System.currentTimeMillis() + 2000;
            while (changed.get() == 0 && System.currentTimeMillis() < deadline) Thread.sleep(20);
            assertEquals("told once, so the page loads the new shell", 1, changed.get());
            // Same bytes with no ETag, as cezar sends it: nothing changed, nothing reloads.
            LoopbackProxy again = cached(cache);
            AtomicInteger reloads = new AtomicInteger();
            again.setOnShellChanged(reloads::incrementAndGet);
            Socket second = connect(again);
            send(second, gated(again, "/", "Sec-Fetch-Dest: document\r\n"));
            readHead(second.getInputStream());
            TunnelFrame recheck = peer.opened.poll(2, TimeUnit.SECONDS);
            peer.reply(TunnelFrame.head(recheck.stream, 200, Arrays.asList(new TunnelFrame.Header("content-type", "text/html"))));
            peer.data(recheck.stream, "<p>new</p>".getBytes(StandardCharsets.UTF_8));
            peer.reply(TunnelFrame.end(recheck.stream));
            Thread.sleep(300);
            assertEquals(0, reloads.get());
            again.close();
            assertEquals("<p>new</p>", new String(cache.get(BundleCache.Kind.SHELL, "/").body, StandardCharsets.UTF_8));
        } finally {
            cachedProxy.close();
        }
    }

    @Test
    public void aRequestWaitsForASessionThatIsComingUp() throws Exception {
        sessionUp = false;
        proxy.setSessionWait(3000);
        Socket socket = connect();
        send(socket, gated("GET", "/api/v1/health", ""));
        assertNull(peer.opened.poll(300, TimeUnit.MILLISECONDS));
        sessionUp = true;
        assertEquals("/api/v1/health", peer.opened.poll(2, TimeUnit.SECONDS).target);
    }

    @Test
    public void aShellThePhoneLacksIsAskedForWholeAndTheFilesItNamesFollow() throws Exception {
        BundleCache cache = new BundleCache(Files.createTempDirectory("bundle").toFile(), 1 << 20);
        LoopbackProxy cachedProxy = cached(cache);
        try {
            Socket socket = connect(cachedProxy);
            send(socket, gated(cachedProxy, "/", "Sec-Fetch-Dest: document\r\nIf-None-Match: \"webview\"\r\n"));
            TunnelFrame open = peer.opened.poll(2, TimeUnit.SECONDS);
            for (TunnelFrame.Header header : open.headers) assertNotEquals("the webview's copy cannot be kept", "if-none-match", header.name);
            peer.reply(TunnelFrame.head(open.stream, 200, Arrays.asList(new TunnelFrame.Header("content-type", "text/html"), new TunnelFrame.Header("etag", "\"1\""))));
            peer.data(open.stream, "<script src=\"/assets/index-A1.js\"></script><link href=\"/assets/index-B2.css\">".getBytes(StandardCharsets.UTF_8));
            peer.reply(TunnelFrame.end(open.stream));
            List<String> fetched = new ArrayList<>();
            for (int i = 0; i < 2; i++) {
                TunnelFrame next = peer.opened.poll(2, TimeUnit.SECONDS);
                fetched.add(next.target);
                peer.reply(TunnelFrame.head(next.stream, 200, IMMUTABLE));
                peer.data(next.stream, next.target.getBytes(StandardCharsets.UTF_8));
                peer.reply(TunnelFrame.end(next.stream));
            }
            assertEquals(Arrays.asList("/assets/index-A1.js", "/assets/index-B2.css"), fetched);
            long deadline = System.currentTimeMillis() + 2000;
            while (cache.get(BundleCache.Kind.ASSET, "/assets/index-B2.css") == null && System.currentTimeMillis() < deadline) Thread.sleep(20);
            assertTrue(cache.hasShell());
            assertNotNull(cache.get(BundleCache.Kind.ASSET, "/assets/index-A1.js"));
            assertNotNull(cache.get(BundleCache.Kind.ASSET, "/assets/index-B2.css"));
        } finally {
            cachedProxy.close();
        }
    }

    @Test
    public void reloadBypassesAStaleShellAfterThisListenerAlreadyRevalidated() throws Exception {
        BundleCache cache = new BundleCache(Files.createTempDirectory("bundle").toFile(), 1 << 20);
        List<TunnelFrame.Header> html = Arrays.asList(
                new TunnelFrame.Header("content-type", "text/html"),
                new TunnelFrame.Header("cache-control", "no-cache"),
                new TunnelFrame.Header("content-length", "7"));
        cache.put(BundleCache.Kind.SHELL, "/", html, "old".getBytes(StandardCharsets.UTF_8));
        LoopbackProxy cachedProxy = cached(cache);
        try {
            Socket first = connect(cachedProxy);
            send(first, gated(cachedProxy, "/manager", "Sec-Fetch-Dest: document\r\n"));
            String firstHead = readHead(first.getInputStream());
            assertEquals("old", new String(readBody(first.getInputStream(), contentLength(firstHead)), StandardCharsets.UTF_8));
            TunnelFrame check = peer.opened.poll(2, TimeUnit.SECONDS);
            assertNotNull("initial revalidation", check);
            peer.head(check.stream, 304);
            peer.reply(TunnelFrame.end(check.stream));

            for (String directive : Arrays.asList("no-cache", "no-store", "max-age=0")) {
                Socket client = connect(cachedProxy);
                send(client, gated(cachedProxy, "/manager?tab=tasks",
                        "Sec-Fetch-Dest: document\r\nCache-Control: " + directive + "\r\nIf-None-Match: old\r\n"));
                TunnelFrame open = peer.opened.poll(2, TimeUnit.SECONDS);
                assertNotNull("reload never reached cezar: " + directive, open);
                assertEquals("/manager?tab=tasks", open.target);
                for (TunnelFrame.Header header : open.headers) {
                    assertNotEquals("reload needs whole HTML", "if-none-match", header.name);
                    assertNotEquals("gate never leaves the phone", "cookie", header.name);
                }
                peer.reply(TunnelFrame.head(open.stream, 200, html));
                peer.data(open.stream, "current".getBytes(StandardCharsets.UTF_8));
                peer.reply(TunnelFrame.end(open.stream));
                String head = readHead(client.getInputStream());
                assertEquals("current", new String(readBody(client.getInputStream(), contentLength(head)), StandardCharsets.UTF_8));
                long deadline = System.currentTimeMillis() + 2000;
                while (!"current".equals(new String(cache.get(BundleCache.Kind.SHELL, "/").body, StandardCharsets.UTF_8))
                        && System.currentTimeMillis() < deadline) {
                    Thread.sleep(20);
                }
                assertEquals("current", new String(cache.get(BundleCache.Kind.SHELL, "/").body, StandardCharsets.UTF_8));
            }
            assertNull("no automatic reload or revalidation loop", peer.opened.poll(100, TimeUnit.MILLISECONDS));

            sessionUp = false;
            Socket offline = connect(cachedProxy);
            send(offline, gated(cachedProxy, "/manager", "Sec-Fetch-Dest: document\r\nCache-Control: no-cache\r\n"));
            assertTrue(readHead(offline.getInputStream()).startsWith("HTTP/1.1 502"));
            assertEquals("current", new String(cache.get(BundleCache.Kind.SHELL, "/").body, StandardCharsets.UTF_8));

            cachedProxy.setSessionWait(3000);
            Socket retry = connect(cachedProxy);
            send(retry, gated(cachedProxy, "/manager", "Sec-Fetch-Dest: document\r\nCache-Control: no-cache\r\n"));
            assertNull("reload waits for reconnect", peer.opened.poll(100, TimeUnit.MILLISECONDS));
            sessionUp = true;
            TunnelFrame resumed = peer.opened.poll(2, TimeUnit.SECONDS);
            assertNotNull("reload did not resume", resumed);
            assertEquals("/manager", resumed.target);
            peer.reply(TunnelFrame.head(resumed.stream, 200, html));
            peer.data(resumed.stream, "current".getBytes(StandardCharsets.UTF_8));
            peer.reply(TunnelFrame.end(resumed.stream));
            String resumedHead = readHead(retry.getInputStream());
            assertEquals("current", new String(readBody(retry.getInputStream(), contentLength(resumedHead)), StandardCharsets.UTF_8));
        } finally {
            cachedProxy.close();
        }
    }
}

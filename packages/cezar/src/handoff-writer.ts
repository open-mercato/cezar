import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { updateHandoffFile } from './handoff.ts';

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_REPLY_BYTES = 5; // "error"
const TIMEOUT_MS = 5_000;
const requestSchema = z.object({ operation: z.enum(['log', 'resume']), text: z.string() }).strict();
type HandoffEdit = z.infer<typeof requestSchema>;

export interface HandoffWriter {
  address: string;
  close(): void;
}

/** Each connection carries one LF-terminated request and one LF-terminated reply. */
function readFrame(socket: Socket, maxBytes: number, receive: (frame: string) => void): void {
  const chunks: Buffer[] = [];
  let bytes = 0;
  const onData = (chunk: Buffer) => {
    const newline = chunk.indexOf('\n');
    const payload = newline === -1 ? chunk : chunk.subarray(0, newline);
    bytes += payload.length;
    if (bytes > maxBytes) {
      socket.destroy();
      return;
    }
    chunks.push(payload);
    if (newline === -1) return;
    socket.off('data', onData);
    receive(Buffer.concat(chunks, bytes).toString('utf8'));
  };
  socket.on('data', onData);
}

/** Managed runs keep the publication context here, including when there is no HTTP cockpit. */
export async function openHandoffWriter(file: string, publish: (value: string) => string): Promise<HandoffWriter> {
  let directory: string | undefined;
  let address: string;
  if (process.platform === 'win32') {
    address = `\\\\.\\pipe\\cezar-handoff-${randomUUID()}`;
  } else {
    // macOS limits pathname sockets to 103 bytes. A nested cezar can inherit a long TMPDIR.
    const temp = Buffer.byteLength(tmpdir()) < 80 ? tmpdir() : '/tmp';
    directory = mkdtempSync(join(temp, 'cz-handoff-'));
    address = join(directory, 'write');
  }
  const clean = () => {
    try { if (directory) rmSync(directory, { recursive: true, force: true }); } catch { /* best effort */ }
  };
  const clients = new Set<Socket>();
  const server = createServer((socket) => {
    clients.add(socket);
    socket.setTimeout(TIMEOUT_MS, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.on('close', () => clients.delete(socket));
    readFrame(socket, MAX_BYTES, (request) => {
      try {
        const { operation, text } = requestSchema.parse(JSON.parse(request));
        updateHandoffFile(file, operation, text, new Date(), publish);
        socket.end('ok\n');
      } catch {
        socket.end('error\n');
      }
    });
  });
  try {
    await new Promise<void>((ready, reject) => {
      server.once('error', reject);
      server.listen(address, () => {
        server.off('error', reject);
        ready();
      });
    });
  } catch (error) {
    clean();
    throw error;
  }
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    for (const socket of clients) socket.destroy();
    server.close(clean);
  };
  server.on('error', close);
  server.unref();
  return { address, close };
}

export async function editPublishedHandoff(address: string, edit: HandoffEdit): Promise<boolean> {
  const request = JSON.stringify(edit);
  if (Buffer.byteLength(request) > MAX_BYTES) return false;
  return new Promise((resolve) => {
    const socket = createConnection(address);
    let success = false;
    socket.setTimeout(TIMEOUT_MS, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    // Windows duplex pipes need a reply while the client is still open.
    socket.on('connect', () => socket.write(`${request}\n`));
    readFrame(socket, MAX_REPLY_BYTES, (reply) => {
      success = reply === 'ok';
      socket.destroy();
    });
    socket.on('close', (hadError) => resolve(!hadError && success));
  });
}

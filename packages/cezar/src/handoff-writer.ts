import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { updateHandoffFile } from './handoff.ts';

const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 5_000;
const requestSchema = z.object({ operation: z.enum(['log', 'resume']), text: z.string() }).strict();
type HandoffEdit = z.infer<typeof requestSchema>;

export interface HandoffWriter {
  address: string;
  close(): void;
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
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    clients.add(socket);
    socket.setTimeout(TIMEOUT_MS, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.on('close', () => clients.delete(socket));
    const chunks: Buffer[] = [];
    let bytes = 0;
    socket.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_BYTES) socket.destroy();
      else chunks.push(chunk);
    });
    socket.on('end', () => {
      if (socket.destroyed) return;
      try {
        const { operation, text } = requestSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        updateHandoffFile(file, operation, text, new Date(), publish);
        socket.end('ok');
      } catch {
        socket.end('error');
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
    let reply = '';
    socket.setTimeout(TIMEOUT_MS, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.on('connect', () => socket.end(request));
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      reply += chunk;
      if (reply.length > 5) socket.destroy();
    });
    socket.on('close', (hadError) => resolve(!hadError && reply === 'ok'));
  });
}

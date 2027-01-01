import { spawn } from 'node:child_process';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export type Received = { path: string; headers: IncomingHttpHeaders; raw: string; body: unknown };
export type Answer = { status: number; body: string; cutShort?: boolean; holdMs?: number };

/** A stand-in for Race Control that records what arrives, decoding the envelope like the real server. */
export class FakeRaceControl {
  answer: Answer = { status: 200, body: '' };
  received: Received[] = [];
  hungUp = 0;
  url = '';
  private server!: Server;

  async start() {
    this.server = createServer((request, response) => {
      let raw = '';
      request.on('data', (chunk) => (raw += String(chunk)));
      request.on('end', () => {
        let body: unknown = raw;
        try {
          const parsed = JSON.parse(raw) as { encoding?: string; data?: string };
          body = parsed.encoding === 'base64' ? Buffer.from(parsed.data ?? '', 'base64').toString('utf8') : parsed;
        } catch {
          // Kept as text.
        }
        this.received.push({ path: request.url!, headers: request.headers, raw, body });
        const { status, body: text, cutShort, holdMs } = this.answer;
        response.on('close', () => {
          if (!response.writableFinished) this.hungUp++;
        });
        setTimeout(() => {
          if (response.destroyed) return;
          response.writeHead(status, cutShort ? { 'content-length': 1000 } : {});
          if (cutShort) response.write(text, () => response.destroy());
          else response.end(text);
        }, holdMs ?? 0);
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/hooks`;
  }

  stop() {
    this.server.closeAllConnections();
    return new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

/** Runs a hook command the way the agents do: `sh -c`, the event on standard input. */
export function runCommand(command: string, input: string, options: { cwd: string; env?: Record<string, string | undefined> }) {
  return new Promise<{ code: number | null; out: string; err: string; ms: number }>((resolve, reject) => {
    const started = performance.now();
    const child = spawn('sh', ['-c', command], { cwd: options.cwd, env: { ...process.env, RACE_CONTROL_TOKEN: 'rc_test', ...options.env } });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => (out += String(chunk)));
    child.stderr.on('data', (chunk) => (err += String(chunk)));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out, err, ms: performance.now() - started }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

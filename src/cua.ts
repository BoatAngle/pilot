// Minimal MCP (JSON-RPC over stdio) client for `cua-driver mcp`.
// One long-lived connection: no per-action process start, and the driver keeps
// its element_index cache between get_window_state and click.
import { spawn } from 'node:child_process';
import type { Duplex, Readable, Writable } from 'node:stream';
import { onLines } from './lines.ts';

export type ToolResult = { data: any; text: string; isError: boolean; ms: number };

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

export class CuaDriver {
  private proc: { stdin: Writable; kill: () => void } | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private stderrTail: string[] = [];

  async start(bin = 'cua-driver'): Promise<void> {
    const proc = spawn(bin, ['mcp'], { stdio: ['pipe', 'pipe', 'pipe'] });
    proc.stderr.on('data', (b: Buffer) => {
      this.stderrTail.push(b.toString());
      if (this.stderrTail.length > 20) this.stderrTail.shift();
    });
    proc.on('exit', (code) => {
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error(`cua-driver exited (${code}): ${this.stderrTail.join('').slice(-400)}`));
      }
      this.pending.clear();
    });
    await this.listen(proc.stdout, proc.stdin, () => proc.kill());
  }

  /** The driver of another Mac, over a connection that is already open. */
  async startOn(link: Duplex): Promise<void> {
    await this.listen(link, link, () => link.destroy());
  }

  private async listen(from: Readable, to: Writable, kill: () => void): Promise<void> {
    this.proc = { stdin: to, kill };
    onLines(from, (line) => this.onLine(line));
    await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'pilot', version: '0.1.0' },
    });
    this.send({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
  }

  private onLine(line: string) {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.id == null) return; // notifications from the server are ignored
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new Error(msg.error.message ?? JSON.stringify(msg.error)));
    else p.resolve(msg.result);
  }

  private send(obj: unknown) {
    if (!this.proc) throw new Error('cua-driver not started');
    this.proc.stdin.write(JSON.stringify(obj) + '\n');
  }

  private request(method: string, params: unknown, timeoutMs = 30_000): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`cua-driver ${method} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  /** A picture a tool gives back (base64), or null. */
  async image(name: string, args: Record<string, unknown>, timeoutMs = 15_000): Promise<string | null> {
    const res = await this.request('tools/call', { name, arguments: args }, timeoutMs).catch(() => null);
    return res?.content?.find((c: any) => c.type === 'image')?.data ?? null;
  }

  async call(name: string, args: Record<string, unknown>, timeoutMs?: number): Promise<ToolResult> {
    const t0 = performance.now();
    const res = await this.request('tools/call', { name, arguments: args }, timeoutMs);
    const text = (res?.content ?? [])
      .filter((c: any) => c.type === 'text')
      .map((c: any) => c.text)
      .join('\n');
    let data = res?.structuredContent;
    if (data == null) {
      try {
        data = JSON.parse(text);
      } catch {
        data = undefined;
      }
    }
    return { data, text, isError: !!res?.isError, ms: performance.now() - t0 };
  }

  stop() {
    this.proc?.stdin.end();
    this.proc?.kill();
    this.proc = null;
  }
}

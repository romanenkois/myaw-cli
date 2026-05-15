import { join } from 'node:path';
import type { Subprocess } from 'bun';
import { MAX_LOG_LINES, localPathToRoot, type ServiceConfig } from '@data';
import { RingBuffer } from './ring-buffer';

export type ServiceStatus = 'idle' | 'starting' | 'running' | 'exited' | 'crashed';
export type LogStream = 'stdout' | 'stderr' | 'system';

export interface LogLine {
  ts: number;
  stream: LogStream;
  text: string;
}

type LogListener = (line: LogLine) => void;
type StatusListener = (status: ServiceStatus) => void;

const ANSI_PATTERN = new RegExp(
  '[\\u001B\\u009B][[\\]()#;?]*' +
    '(?:(?:(?:[a-zA-Z0-9]*(?:;[a-zA-Z0-9]*)*)?\\u0007)' +
    '|(?:(?:\\d{1,4}(?:;\\d{0,4})*)?[0-9A-PRZcf-ntqry=><~]))',
  'g',
);

function stripAnsi(s: string): string {
  return s.replace(ANSI_PATTERN, '');
}

export class ServiceProcess {
  readonly config: ServiceConfig;
  readonly buffer: RingBuffer<LogLine>;

  status: ServiceStatus = 'idle';
  pid?: number;
  exitCode?: number;
  startedAt?: number;

  private proc?: Subprocess<'ignore', 'pipe', 'pipe'>;
  private logListeners = new Set<LogListener>();
  private statusListeners = new Set<StatusListener>();
  private stopPromise?: Promise<void>;

  constructor(config: ServiceConfig) {
    this.config = config;
    this.buffer = new RingBuffer<LogLine>(MAX_LOG_LINES);
  }

  start(): void {
    if (this.status === 'starting' || this.status === 'running') return;

    this.setStatus('starting');
    this.exitCode = undefined;
    this.startedAt = Date.now();

    const cwd = join(localPathToRoot, this.config.localPath);
    this.emit(
      'system',
      `$ ${this.config.command} ${this.config.args.join(' ')}  (cwd: ${cwd})`,
    );

    let subproc: Subprocess<'ignore', 'pipe', 'pipe'>;
    try {
      subproc = Bun.spawn({
        cmd: ['setsid', this.config.command, ...this.config.args],
        cwd,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        env: {
          ...process.env,
          FORCE_COLOR: '0',
          ...this.config.env,
        },
      });
    } catch (err) {
      this.emit('system', `failed to spawn: ${(err as Error).message}`);
      this.setStatus('crashed');
      return;
    }

    this.proc = subproc;
    this.pid = subproc.pid;
    this.setStatus('running');

    this.pipeStream(subproc.stdout, 'stdout');
    this.pipeStream(subproc.stderr, 'stderr');

    subproc.exited.then((code) => {
      this.exitCode = code ?? undefined;
      this.emit('system', `exited with code ${code}`);
      this.setStatus(code === 0 ? 'exited' : 'crashed');
      this.proc = undefined;
      this.pid = undefined;
    });
  }

  async stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    const proc = this.proc;
    if (!proc || !this.pid) return;

    const pid = this.pid;
    this.stopPromise = (async () => {
      this.emit('system', 'stopping…');
      this.killGroup(pid, 'SIGTERM');

      const killed = await Promise.race([
        proc.exited.then(() => true),
        new Promise<boolean>((r) => setTimeout(() => r(false), 2000)),
      ]);

      if (!killed) {
        this.emit('system', 'force killing…');
        this.killGroup(pid, 'SIGKILL');
        await proc.exited.catch(() => {});
      }
    })().finally(() => {
      this.stopPromise = undefined;
    });

    return this.stopPromise;
  }

  async restart(): Promise<void> {
    await this.stop();
    this.start();
  }

  onLog(cb: LogListener): () => void {
    this.logListeners.add(cb);
    return () => this.logListeners.delete(cb);
  }

  onStatus(cb: StatusListener): () => void {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  }

  private killGroup(pid: number, signal: NodeJS.Signals): void {
    try {
      process.kill(-pid, signal);
    } catch {
      try {
        process.kill(pid, signal);
      } catch {
        /* already gone */
      }
    }
  }

  private async pipeStream(
    stream: ReadableStream<Uint8Array>,
    kind: LogStream,
  ): Promise<void> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let carry = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        const chunk = carry + decoder.decode(value, { stream: true });
        const lines = chunk.split('\n');
        carry = lines.pop() ?? '';
        for (const line of lines) {
          this.emit(kind, stripAnsi(line));
        }
      }
      if (carry.length) this.emit(kind, stripAnsi(carry));
    } catch (err) {
      this.emit('system', `stream error (${kind}): ${(err as Error).message}`);
    }
  }

  private emit(stream: LogStream, text: string): void {
    const line: LogLine = { ts: Date.now(), stream, text };
    this.buffer.push(line);
    for (const l of this.logListeners) l(line);
  }

  private setStatus(s: ServiceStatus): void {
    if (this.status === s) return;
    this.status = s;
    for (const l of this.statusListeners) l(s);
  }
}

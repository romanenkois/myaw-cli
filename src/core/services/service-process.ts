import { resolve, sep } from 'node:path';
import type { Subprocess } from 'bun';
import { MAX_LOG_LINES, localPathToRoot, type ServiceConfig } from '@data';
import { RingBuffer } from './ring-buffer';
import { sanitizeLogText } from './sanitize';

export type ServiceStatus =
  | 'idle'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'exited'
  | 'crashed';
export type LogStream = 'stdout' | 'stderr' | 'system';

export interface LogLine {
  id: number;
  ts: number;
  stream: LogStream;
  text: string;
}

type LogListener = (line: LogLine) => void;
type StatusListener = (status: ServiceStatus) => void;
type ClearListener = () => void;

// Env vars forwarded to children. Keeps secrets that live in the parent
// shell (cloud creds, API tokens, SSH sockets) from leaking into every
// spawned dev server. Add to this list, not to the spread of process.env.
const ENV_ALLOWLIST = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'TMPDIR',
  'TMP',
  'TEMP',
  'NODE_ENV',
  'PWD',
] as const;

function baseEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ENV_ALLOWLIST) {
    const v = process.env[k];
    if (v !== undefined) out[k] = v;
  }
  // Pass through LC_* variants without enumerating every locale category.
  for (const k of Object.keys(process.env)) {
    if (k.startsWith('LC_') && process.env[k] !== undefined) {
      out[k] = process.env[k]!;
    }
  }
  return out;
}

// `setsid` puts the child into its own session and process group so we can
// SIGTERM the whole tree on stop (npm run dev forks more processes). Only
// reliably present on Linux/BSD; macOS ships it via brew util-linux.
const SETSID_PATH: string | null = (() => {
  if (process.platform === 'win32') return null;
  try {
    return Bun.which('setsid');
  } catch {
    return null;
  }
})();

function containedPath(root: string, child: string): string {
  const rootAbs = resolve(root);
  const target = resolve(rootAbs, child);
  if (target !== rootAbs && !target.startsWith(rootAbs + sep)) {
    throw new Error(
      `service localPath escapes workspace root: ${child} -> ${target}`,
    );
  }
  return target;
}

let nextLineId = 1;

export class ServiceProcess {
  readonly config: ServiceConfig;
  readonly buffer: RingBuffer<LogLine>;

  status: ServiceStatus = 'idle';
  pid?: number;
  exitCode?: number;
  startedAt?: number;

  private proc?: Subprocess<'ignore', 'pipe', 'pipe'>;
  private spawnGuard = false;
  private logListeners = new Set<LogListener>();
  private statusListeners = new Set<StatusListener>();
  private clearListeners = new Set<ClearListener>();
  private stopPromise?: Promise<void>;
  private usedProcessGroup = false;

  constructor(config: ServiceConfig) {
    this.config = config;
    this.buffer = new RingBuffer<LogLine>(MAX_LOG_LINES);
  }

  start(): void {
    if (this.spawnGuard) return;
    if (
      this.status === 'starting' ||
      this.status === 'running' ||
      this.status === 'stopping'
    ) {
      return;
    }
    this.spawnGuard = true;

    this.setStatus('starting');
    this.exitCode = undefined;
    this.startedAt = Date.now();

    let cwd: string;
    try {
      cwd = containedPath(localPathToRoot, this.config.localPath);
    } catch (err) {
      this.emit('system', (err as Error).message);
      this.setStatus('crashed');
      this.spawnGuard = false;
      return;
    }

    const cmd = SETSID_PATH
      ? [SETSID_PATH, this.config.command, ...this.config.args]
      : [this.config.command, ...this.config.args];

    this.emit(
      'system',
      `$ ${this.config.command} ${this.config.args.join(' ')}  (cwd: ${cwd})`,
    );
    if (!SETSID_PATH) {
      this.emit(
        'system',
        'note: setsid not found — child process group cleanup is best-effort',
      );
    }

    let subproc: Subprocess<'ignore', 'pipe', 'pipe'>;
    try {
      subproc = Bun.spawn({
        cmd,
        cwd,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        env: {
          ...baseEnv(),
          FORCE_COLOR: '0',
          NO_COLOR: '1',
          ...this.config.env,
        },
      });
    } catch (err) {
      this.emit('system', `failed to spawn: ${(err as Error).message}`);
      this.setStatus('crashed');
      this.spawnGuard = false;
      return;
    }

    this.proc = subproc;
    this.pid = subproc.pid;
    this.usedProcessGroup = SETSID_PATH !== null;
    this.setStatus('running');
    this.spawnGuard = false;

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
    const useGroup = this.usedProcessGroup;
    this.setStatus('stopping');

    this.stopPromise = (async () => {
      this.emit('system', 'stopping…');
      this.signal(proc, pid, useGroup, 'SIGTERM');

      const killed = await Promise.race([
        proc.exited.then(() => true),
        new Promise<boolean>((r) => setTimeout(() => r(false), 2000)),
      ]);

      if (!killed) {
        this.emit('system', 'force killing…');
        this.signal(proc, pid, useGroup, 'SIGKILL');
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

  clear(): void {
    this.buffer.clear();
    for (const l of this.clearListeners) l();
  }

  onLog(cb: LogListener): () => void {
    this.logListeners.add(cb);
    return () => this.logListeners.delete(cb);
  }

  onStatus(cb: StatusListener): () => void {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  }

  onClear(cb: ClearListener): () => void {
    this.clearListeners.add(cb);
    return () => this.clearListeners.delete(cb);
  }

  private signal(
    proc: Subprocess,
    pid: number,
    useGroup: boolean,
    signal: NodeJS.Signals,
  ): void {
    if (useGroup) {
      try {
        process.kill(-pid, signal);
        return;
      } catch {
        // process group already gone — fall through to per-pid attempt
      }
    }
    try {
      proc.kill(signal);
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
        const lines = chunk.split(/\r?\n/);
        carry = lines.pop() ?? '';
        for (const line of lines) {
          this.emit(kind, sanitizeLogText(line));
        }
      }
      if (carry.length) this.emit(kind, sanitizeLogText(carry));
    } catch (err) {
      this.emit('system', `stream error (${kind}): ${(err as Error).message}`);
    }
  }

  private emit(stream: LogStream, text: string): void {
    const line: LogLine = { id: nextLineId++, ts: Date.now(), stream, text };
    this.buffer.push(line);
    for (const l of this.logListeners) l(line);
  }

  private setStatus(s: ServiceStatus): void {
    if (this.status === s) return;
    this.status = s;
    for (const l of this.statusListeners) l(s);
  }
}

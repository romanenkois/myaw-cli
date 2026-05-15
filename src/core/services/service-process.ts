import { existsSync, realpathSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import type { Subprocess } from 'bun';
import { MAX_LOG_LINES, localPathToRoot, type ServiceConfig } from '@data';
import { RingBuffer } from './ring-buffer';
import { sanitizeLogText } from './sanitize';

// Narrow `unknown` from catch clauses to a printable string. Avoids the
// `(err as Error).message` cast pattern, which lies to the type system when
// the thrown value isn't actually an Error.
function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// Upper bound on a single log line assembled from chunked stdout/stderr.
// If a child streams >64 KiB without ever emitting `\n` (binary garbage,
// runaway progress bar, etc.), pipeStream force-emits the prefix as a
// synthetic line tagged `[truncated]` and continues, instead of letting
// `carry` grow without bound and OOM the parent.
const MAX_LINE_BYTES = 64 * 1024;

export type ServiceStatus =
  | 'idle'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'exited'
  | 'stopped'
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
// Hardcoded paths only — resolving via inherited PATH is a PATH-poisoning
// vector (attacker drops a `setsid` shim earlier in PATH and gets arbitrary
// code execution under this user). Cached at module init.
const SETSID_PATH: string | null = (() => {
  if (process.platform === 'win32') return null;
  for (const p of ['/usr/bin/setsid', '/bin/setsid']) {
    try {
      if (existsSync(p)) return p;
    } catch {
      // ignore; try next
    }
  }
  return null;
})();

function containedPath(root: string, child: string): string {
  const rootAbs = resolve(root);
  const target = resolve(rootAbs, child);
  if (target !== rootAbs && !target.startsWith(rootAbs + sep)) {
    throw new Error(
      `service localPath escapes workspace root: ${child} -> ${target}`,
    );
  }
  // Defence against symlink escapes: resolve real paths and re-check.
  // Falls back to the lexical check above when realpath throws (the target
  // doesn't exist yet — services may not be cloned), since there's nothing
  // to follow in that case.
  try {
    const rootReal = realpathSync(rootAbs);
    const targetReal = realpathSync(target);
    if (targetReal !== rootReal && !targetReal.startsWith(rootReal + sep)) {
      throw new Error(
        `service localPath escapes workspace root via symlink: ${child} -> ${targetReal}`,
      );
    }
    return targetReal;
  } catch (err) {
    if (err instanceof Error && err.message.includes('escapes workspace')) {
      throw err;
    }
    // realpath failed (ENOENT etc.) — accept the lexically-validated target.
    return target;
  }
}

let nextLineId = 1;

export class ServiceProcess {
  readonly config: ServiceConfig;
  readonly buffer: RingBuffer<LogLine>;

  private _status: ServiceStatus = 'idle';
  private _pid?: number;
  private _exitCode?: number;
  private _exitSignal?: string;
  private _startedAt?: number;

  private proc?: Subprocess<'ignore', 'pipe', 'pipe'>;
  private spawnGuard = false;
  private logListeners = new Set<LogListener>();
  private statusListeners = new Set<StatusListener>();
  private clearListeners = new Set<ClearListener>();
  private stopPromise?: Promise<void>;
  private usedProcessGroup = false;
  private _requestedStop = false;
  // Resolved by the exit handler *after* all per-spawn state has been
  // cleaned up. stop() / restart() await this (not `proc.exited`) so they
  // see a fully-quiesced ServiceProcess on return.
  private exitedPromise?: Promise<void>;

  constructor(config: ServiceConfig) {
    this.config = config;
    this.buffer = new RingBuffer<LogLine>(MAX_LOG_LINES);
  }

  get status(): ServiceStatus {
    return this._status;
  }

  get pid(): number | undefined {
    return this._pid;
  }

  get exitCode(): number | undefined {
    return this._exitCode;
  }

  get exitSignal(): string | undefined {
    return this._exitSignal;
  }

  get startedAt(): number | undefined {
    return this._startedAt;
  }

  start(): void {
    if (this.spawnGuard) return;
    if (
      this._status === 'starting' ||
      this._status === 'running' ||
      this._status === 'stopping'
    ) {
      return;
    }
    this.spawnGuard = true;

    this._exitCode = undefined;
    this._exitSignal = undefined;
    this._startedAt = Date.now();
    this._requestedStop = false;
    this.setStatus('starting');

    let cwd: string;
    try {
      cwd = containedPath(localPathToRoot, this.config.localPath);
    } catch (err) {
      this.emit('system', errMsg(err));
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

    // Without setsid we still want the child to be a process-group leader
    // so SIGTERM reaches its descendants. Bun's `detached: true` does that
    // on POSIX; on Windows there's no group concept to opt into.
    const useDetached = SETSID_PATH === null && process.platform !== 'win32';

    let subproc: Subprocess<'ignore', 'pipe', 'pipe'>;
    try {
      subproc = Bun.spawn({
        cmd,
        cwd,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        ...(useDetached ? { detached: true } : {}),
        env: {
          ...baseEnv(),
          FORCE_COLOR: '0',
          NO_COLOR: '1',
          ...this.config.env,
        },
      });
    } catch (err) {
      this.emit('system', `failed to spawn: ${errMsg(err)}`);
      this.setStatus('crashed');
      this.spawnGuard = false;
      return;
    }

    this.proc = subproc;
    this._pid = subproc.pid;
    this.usedProcessGroup = SETSID_PATH !== null || useDetached;

    // Resolve once the exit handler for *this* spawn finishes cleaning up.
    // Captured in a local so a subsequent spawn can replace `this.exitedPromise`
    // without confusing this iteration.
    let resolveExited!: () => void;
    const exitedPromise = new Promise<void>((resolve) => {
      resolveExited = resolve;
    });
    this.exitedPromise = exitedPromise;

    this.setStatus('running');
    this.spawnGuard = false;

    this.pipeStream(subproc.stdout, 'stdout').catch((err) =>
      this.emit('system', `stream error: ${errMsg(err)}`),
    );
    this.pipeStream(subproc.stderr, 'stderr').catch((err) =>
      this.emit('system', `stream error: ${errMsg(err)}`),
    );

    subproc.exited
      .then((code) => {
        // Stale exit handler: a fresh spawn already replaced `this.proc`.
        // Anything we do here would stomp the new run, so bail out completely.
        if (this.proc !== subproc) return;

        // Bun exposes the signal name when the child died from a signal; fall
        // back to undefined if the field is missing on older bun-types.
        const sig =
          (subproc as { signalCode?: NodeJS.Signals | null }).signalCode ??
          undefined;
        const requested = this._requestedStop;

        this._exitCode = code ?? undefined;
        this._exitSignal = sig ?? undefined;
        this.emit(
          'system',
          `exited with code ${code}${sig ? ` (signal ${sig})` : ''}`,
        );

        let nextStatus: ServiceStatus;
        if (requested) {
          // Operator-initiated stop. SIGTERM exits commonly report code 143
          // (128+SIGTERM) or 137 (128+SIGKILL) — those are *not* crashes.
          nextStatus = 'stopped';
        } else if (code === 0) {
          nextStatus = 'exited';
        } else {
          nextStatus = 'crashed';
        }

        this.proc = undefined;
        this._pid = undefined;
        this._requestedStop = false;
        this.setStatus(nextStatus);

        // Resolve *after* full cleanup so awaiters observe a quiesced FSM.
        resolveExited();
      })
      .catch((err) => {
        // The exit handler itself threw (listener fanout shouldn't, but a
        // bad subscriber could). Make sure the FSM still settles instead of
        // hanging in `stopping`/`running`, and that exitedPromise resolves.
        if (this.proc === subproc) {
          this.proc = undefined;
          this._pid = undefined;
          this._requestedStop = false;
          this.emit('system', `exit handler error: ${errMsg(err)}`);
          this.setStatus('crashed');
        }
        resolveExited();
      });

    // If stop() was called while we were still in 'starting' (no `proc` to
    // signal yet), the flag was set synchronously above. Honor it now.
    if (this._requestedStop) {
      void this.stop();
    }
  }

  async stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;

    // Record intent synchronously so the exit handler can pick 'stopped'
    // rather than 'crashed' for SIGTERM-induced non-zero exits, and so a
    // stop() racing 'starting' isn't silently dropped.
    this._requestedStop = true;

    // No process yet — either we're 'idle'/'exited'/'crashed'/'stopped', or
    // we're 'starting' before the spawn returned. In the 'starting' case,
    // start() will observe `_requestedStop` and re-invoke us once `proc`
    // exists; in the terminal cases there is nothing to kill.
    const proc = this.proc;
    if (!proc || this._pid === undefined) {
      // For terminal / pre-spawn states the flag has no consumer, so clear
      // it to avoid leaking intent into the *next* organic exit.
      if (this._status !== 'starting') this._requestedStop = false;
      return;
    }

    const pid = this._pid;
    const useGroup = this.usedProcessGroup;
    const exitedPromise = this.exitedPromise;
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

      // Wait for the exit handler to finish cleanup (clearing this.proc,
      // setting terminal status, etc.) so callers see a fully-quiesced FSM.
      if (exitedPromise) await exitedPromise;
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
    for (const l of this.clearListeners) {
      try {
        l();
      } catch {
        // Swallow listener throws so one bad subscriber can't break the
        // synchronous fanout for the rest.
      }
    }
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
    proc: Subprocess<'ignore', 'pipe', 'pipe'>,
    pid: number,
    useGroup: boolean,
    sig: NodeJS.Signals,
  ): void {
    if (useGroup) {
      try {
        process.kill(-pid, sig);
        return;
      } catch {
        // process group already gone — fall through to per-pid attempt
      }
    }
    try {
      proc.kill(sig);
    } catch {
      try {
        process.kill(pid, sig);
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
    // Outer try/finally guarantees the reader lock is released even if the
    // inner catch's emit() somehow throws (bad log listener). The inner
    // try/catch handles the read loop's normal failure mode (closed stream).
    try {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          carry += decoder.decode(value, { stream: true });
          // Hard cap: if a single line grows past MAX_LINE_BYTES with no
          // newline in sight, flush the prefix as a synthetic truncated
          // line and keep the tail as the new carry. Prevents OOM from a
          // child that streams binary without `\n`.
          while (carry.length > MAX_LINE_BYTES) {
            const head = carry.slice(0, MAX_LINE_BYTES);
            carry = carry.slice(MAX_LINE_BYTES);
            this.emit(kind, `${sanitizeLogText(head)} [truncated]`);
          }
          const lines = carry.split(/\r?\n/);
          carry = lines.pop() ?? '';
          for (const line of lines) {
            this.emit(kind, sanitizeLogText(line));
          }
        }
        if (carry.length) this.emit(kind, sanitizeLogText(carry));
      } catch (err) {
        this.emit('system', `stream error (${kind}): ${errMsg(err)}`);
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Already released or stream errored — nothing to do.
      }
    }
  }

  private emit(stream: LogStream, text: string): void {
    const line: LogLine = { id: nextLineId++, ts: Date.now(), stream, text };
    this.buffer.push(line);
    for (const l of this.logListeners) {
      try {
        l(line);
      } catch {
        // Swallow listener throws so one bad subscriber can't break the
        // synchronous fanout for the rest. Don't recurse into emit() here.
      }
    }
  }

  private setStatus(s: ServiceStatus): void {
    if (this._status === s) return;
    this._status = s;
    for (const l of this.statusListeners) {
      try {
        l(s);
      } catch {
        // Swallow listener throws so one bad subscriber can't break the
        // synchronous fanout for the rest.
      }
    }
  }
}

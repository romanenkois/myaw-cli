import {
  MAX_LOG_LINES,
  systemServicesConfig,
  type SystemServiceConfig,
} from '@data';
import { RingBuffer } from './ring-buffer';
import { sanitizeLogText } from './sanitize';
import type { LogLine } from './service-process';
import {
  SYSTEMCTL_PATH,
  SudoAuthError,
  sudoSession,
  systemctlAvailable,
} from './sudo-session';

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Lifecycle of a host `systemd` unit, derived from `ActiveState` (plus
 * `LoadState=not-found` for a misconfigured/absent unit). `unknown` means we
 * couldn't read it at all (no systemctl, spawn failed, never polled yet).
 */
export type SystemServiceState =
  | 'unknown'
  | 'not-found'
  | 'inactive'
  | 'activating'
  | 'active'
  | 'deactivating'
  | 'failed';

export type SystemAction = 'start' | 'stop' | 'restart';

type StateListener = (state: SystemServiceState) => void;
type LogListener = (line: LogLine) => void;

const POLL_INTERVAL_MS = 3000;

let nextLineId = 1;

/**
 * Parse `key=value` lines from `systemctl show` into the state union.
 * `systemctl show` is **unprivileged** — reading status never needs sudo, so
 * the Statuses page can reflect live state without ever prompting.
 */
export function parseShow(text: string): SystemServiceState {
  const props = new Map<string, string>();
  for (const line of text.split('\n')) {
    const eq = line.indexOf('=');
    if (eq > 0) props.set(line.slice(0, eq), line.slice(eq + 1).trim());
  }
  if (props.get('LoadState') === 'not-found') return 'not-found';
  switch (props.get('ActiveState')) {
    case 'active':
    case 'reloading':
      return 'active';
    case 'activating':
      return 'activating';
    case 'deactivating':
      return 'deactivating';
    case 'failed':
      return 'failed';
    case 'inactive':
      return 'inactive';
    default:
      return 'unknown';
  }
}

export class SystemService {
  readonly config: SystemServiceConfig;
  readonly buffer: RingBuffer<LogLine>;

  private _state: SystemServiceState = 'unknown';
  private _enabled?: string; // UnitFileState, for display only
  private actionInFlight = false;
  private stateListeners = new Set<StateListener>();
  private logListeners = new Set<LogListener>();

  constructor(config: SystemServiceConfig) {
    this.config = config;
    this.buffer = new RingBuffer<LogLine>(MAX_LOG_LINES);
  }

  get state(): SystemServiceState {
    return this._state;
  }

  get enabled(): string | undefined {
    return this._enabled;
  }

  get busy(): boolean {
    return this.actionInFlight;
  }

  onState(cb: StateListener): () => void {
    this.stateListeners.add(cb);
    return () => this.stateListeners.delete(cb);
  }

  onLog(cb: LogListener): () => void {
    this.logListeners.add(cb);
    return () => this.logListeners.delete(cb);
  }

  /** Unprivileged `systemctl show` → refresh `_state`/`_enabled`. */
  async refresh(): Promise<void> {
    if (SYSTEMCTL_PATH === null) {
      this.setState('unknown');
      return;
    }
    try {
      const proc = Bun.spawn({
        cmd: [
          SYSTEMCTL_PATH,
          'show',
          this.config.unit,
          '--property=ActiveState',
          '--property=SubState',
          '--property=UnitFileState',
          '--property=LoadState',
        ],
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'ignore',
      });
      const [out] = await Promise.all([
        new Response(proc.stdout).text(),
        proc.exited,
      ]);
      const uf = out
        .split('\n')
        .find((l) => l.startsWith('UnitFileState='));
      if (uf) this._enabled = uf.slice('UnitFileState='.length).trim();
      this.setState(parseShow(out));
    } catch (err) {
      this.emit(`status read failed: ${errMsg(err)}`);
      this.setState('unknown');
    }
  }

  /**
   * Run a privileged `systemctl <action> <unit>`. Resolves once the command
   * completes (status is refreshed before returning). Rethrows
   * {@link SudoAuthError} so the UI can prompt / re-prompt; other failures are
   * surfaced as log lines and reflected in the refreshed state.
   */
  async run(action: SystemAction): Promise<void> {
    if (this.actionInFlight) return;
    if (!systemctlAvailable()) {
      this.emit('systemctl/sudo not available on this host');
      return;
    }
    this.actionInFlight = true;
    this.setState(action === 'stop' ? 'deactivating' : 'activating');
    this.emit(`$ sudo systemctl ${action} ${this.config.unit}`);
    try {
      const res = await sudoSession.runPrivileged([action, this.config.unit]);
      const outText = `${res.stdout}${res.stderr}`.trim();
      if (outText) {
        for (const line of outText.split('\n')) {
          this.emit(sanitizeLogText(line));
        }
      }
      this.emit(
        res.code === 0
          ? `done (${action} ${this.config.unit})`
          : `systemctl exited ${res.code}`,
      );
    } catch (err) {
      if (err instanceof SudoAuthError) {
        this.emit('authentication failed');
        this.actionInFlight = false;
        await this.refresh();
        throw err; // let the UI prompt / re-prompt
      }
      this.emit(`action failed: ${errMsg(err)}`);
    } finally {
      this.actionInFlight = false;
    }
    await this.refresh();
  }

  private emit(text: string): void {
    const line: LogLine = {
      id: nextLineId++,
      ts: Date.now(),
      stream: 'system',
      text,
    };
    this.buffer.push(line);
    for (const l of this.logListeners) {
      try {
        l(line);
      } catch {
        // one bad subscriber shouldn't break the fanout
      }
    }
  }

  private setState(s: SystemServiceState): void {
    if (this._state === s) return;
    this._state = s;
    for (const l of this.stateListeners) {
      try {
        l(s);
      } catch {
        // swallow listener throws
      }
    }
  }
}

class SystemServiceManager {
  private byName = new Map<string, SystemService>();
  private units: ReadonlySet<string>;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private subscribers = 0;

  constructor() {
    for (const cfg of systemServicesConfig) {
      if (this.byName.has(cfg.name)) {
        throw new Error(
          `duplicate system service name in systemServicesConfig: "${cfg.name}"`,
        );
      }
      this.byName.set(cfg.name, new SystemService(cfg));
    }
    // Allowlist: the only units any privileged call may ever target.
    this.units = new Set(systemServicesConfig.map((c) => c.unit));
  }

  available(): boolean {
    return systemctlAvailable();
  }

  list(): SystemService[] {
    return Array.from(this.byName.values());
  }

  get(name: string): SystemService | undefined {
    return this.byName.get(name);
  }

  /** Reject any unit not in the configured allowlist (defence in depth — the
   *  manager only ever holds configured units, but this guards future calls). */
  private assertAllowed(svc: SystemService): void {
    if (!this.units.has(svc.config.unit)) {
      throw new Error(`unit not in allowlist: ${svc.config.unit}`);
    }
  }

  async run(name: string, action: SystemAction): Promise<void> {
    const svc = this.byName.get(name);
    if (!svc) return;
    this.assertAllowed(svc);
    await svc.run(action);
  }

  async refreshAll(): Promise<void> {
    await Promise.all(this.list().map((s) => s.refresh()));
  }

  /**
   * Start a required-or-not unit and wait until it reports `active`, bounded
   * by `timeoutMs`. Returns whether it reached `active`. Used by the
   * "Just start all" sequence to decide abort.
   */
  async startAndWait(name: string, timeoutMs = 15000): Promise<boolean> {
    const svc = this.byName.get(name);
    if (!svc) return false;
    // Compare a throwaway copy, not `svc.state` directly: type-guarding the
    // property reference would persist the narrowing across the awaits below
    // (TS can't see `run()`/`refresh()` mutate it) and flag every later
    // comparison as a no-overlap error.
    const initial = svc.state;
    if (initial === 'active') return true;
    await this.run(name, 'start');
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const st = svc.state;
      if (st === 'active') return true;
      if (st === 'failed' || st === 'not-found') return false;
      if (Date.now() >= deadline) return false;
      await new Promise((r) => setTimeout(r, 500));
      await svc.refresh();
    }
  }

  /** Ref-counted polling: runs only while the UI has subscribers. */
  acquirePolling(): () => void {
    this.subscribers += 1;
    if (this.subscribers === 1 && this.available()) {
      void this.refreshAll();
      this.pollTimer = setInterval(() => {
        void this.refreshAll();
      }, POLL_INTERVAL_MS);
    }
    return () => {
      this.subscribers = Math.max(0, this.subscribers - 1);
      if (this.subscribers === 0 && this.pollTimer) {
        clearInterval(this.pollTimer);
        this.pollTimer = null;
      }
    };
  }
}

export const systemServiceManager = new SystemServiceManager();

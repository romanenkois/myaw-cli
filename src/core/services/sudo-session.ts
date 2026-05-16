import { existsSync } from 'node:fs';

/**
 * The single privileged-command choke point.
 *
 * The only privileged operation this app performs is `systemctl <verb> <unit>`.
 * Rather than expose a general "run anything as root" surface, this module
 * hardcodes `sudo … systemctl` and only lets the caller choose the systemctl
 * arguments — so even a compromised UI can't ask sudo to run an arbitrary
 * binary.
 *
 * The sudo password is held **in process memory only** for the session:
 *  - never placed in argv (visible in `ps`) or env,
 *  - never written to the log ring buffer or any `emit()`,
 *  - fed to `sudo -S` on **stdin** only,
 *  - wiped by `clear()` (called on shutdown and after an auth failure).
 *
 * `-k` is passed so sudo ignores its own credential cache and always consumes
 * the password we supply — the cache lives here, in-app, for one session, not
 * in sudo's timestamp file.
 */

// Hardcoded absolute paths only. Resolving `sudo`/`systemctl` through the
// inherited PATH is a PATH-poisoning RCE vector (attacker drops a shim earlier
// in PATH). Mirrors the SETSID_PATH hardening in service-process.ts.
function firstExisting(paths: readonly string[]): string | null {
  for (const p of paths) {
    try {
      if (existsSync(p)) return p;
    } catch {
      // ignore; try next
    }
  }
  return null;
}

const SUDO_PATH: string | null =
  process.platform === 'win32'
    ? null
    : firstExisting(['/usr/bin/sudo', '/bin/sudo']);

export const SYSTEMCTL_PATH: string | null =
  process.platform === 'win32'
    ? null
    : firstExisting(['/usr/bin/systemctl', '/bin/systemctl', '/sbin/systemctl']);

/** True when the host has both sudo and systemctl — i.e. the system-service
 *  feature can function at all. The UI uses this for graceful degradation. */
export function systemctlAvailable(): boolean {
  return SUDO_PATH !== null && SYSTEMCTL_PATH !== null;
}

/** Thrown when sudo rejects the password (or none is cached yet). The UI
 *  catches this specifically to (re-)prompt rather than show a raw error. */
export class SudoAuthError extends Error {
  constructor(message = 'sudo authentication failed') {
    super(message);
    this.name = 'SudoAuthError';
  }
}

export interface PrivilegedResult {
  code: number;
  stdout: string;
  stderr: string;
}

// A conservative env for the sudo child. Binaries are resolved by absolute
// path so PATH can't redirect them; this is just enough for sudo/systemctl to
// behave (PAM, locale). We deliberately don't forward the parent env.
function sudoEnv(): Record<string, string> {
  const out: Record<string, string> = {
    PATH: '/usr/sbin:/usr/bin:/sbin:/bin',
  };
  for (const k of ['LANG', 'LC_ALL', 'LC_CTYPE', 'TERM'] as const) {
    const v = process.env[k];
    if (v !== undefined) out[k] = v;
  }
  return out;
}

const AUTH_FAILURE_RE =
  /incorrect password|sorry, try again|password is required|authentication failure/i;

class SudoSession {
  // Held only here, only as long as the session lives.
  private password: string | null = null;

  setPassword(pw: string): void {
    this.password = pw;
  }

  hasPassword(): boolean {
    return this.password !== null;
  }

  /** Drop the cached password. Called on shutdown and after an auth failure. */
  clear(): void {
    this.password = null;
  }

  /**
   * Run `sudo systemctl <args>` with the cached password fed on stdin.
   *
   * Throws {@link SudoAuthError} when no password is cached or sudo rejects it
   * (the password is cleared in that case so the next attempt re-prompts).
   * Any other non-zero exit is returned in {@link PrivilegedResult} for the
   * caller to interpret (it's a systemctl failure, not an auth failure).
   */
  async runPrivileged(systemctlArgs: string[]): Promise<PrivilegedResult> {
    if (SUDO_PATH === null || SYSTEMCTL_PATH === null) {
      throw new Error('sudo or systemctl not found on this host');
    }
    const pw = this.password;
    if (pw === null) {
      throw new SudoAuthError('no sudo password cached');
    }

    // -S: read password from stdin. -k: ignore sudo's own timestamp cache so
    // it always consumes our password (deterministic). -p '': empty prompt
    // (we discard it anyway). -- : end of sudo options; everything after is
    // the command. The password is NEVER in this array.
    const proc = Bun.spawn({
      cmd: [
        SUDO_PATH,
        '-S',
        '-k',
        '-p',
        '',
        '--',
        SYSTEMCTL_PATH,
        ...systemctlArgs,
      ],
      stdin: new TextEncoder().encode(`${pw}\n`),
      stdout: 'pipe',
      stderr: 'pipe',
      env: sudoEnv(),
    });

    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);

    if (code !== 0 && AUTH_FAILURE_RE.test(stderr)) {
      // Wrong password — force a fresh prompt next time.
      this.clear();
      throw new SudoAuthError();
    }

    return { code, stdout, stderr };
  }
}

export const sudoSession = new SudoSession();

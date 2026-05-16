import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { localPathToRoot, terminalCommand } from '@data';
import { containedPath } from './contained-path';

/**
 * Open a new terminal window with `claude` running in a service's directory.
 *
 * Linux has no single "open a terminal" command, so we resolve an emulator in
 * priority order (explicit config → $TERMINAL → the Debian/Ubuntu
 * `x-terminal-emulator` alternative → a probe list) and adapt the argv to that
 * emulator's family. The shell is kept alive after `claude` exits so the user
 * can keep working in that directory.
 *
 * Never throws into the UI: returns a tagged failure the caller can render.
 */

export type LaunchResult =
  | { ok: true; emulator: string }
  | {
      ok: false;
      reason: 'no-emulator' | 'path-missing' | 'spawn-failed';
      detail: string;
    };

// Tried in order when nothing is pinned via config/$TERMINAL.
const PROBE_LIST = [
  'x-terminal-emulator',
  'kitty',
  'alacritty',
  'wezterm',
  'gnome-terminal',
  'konsole',
  'xfce4-terminal',
  'foot',
  'xterm',
] as const;

// GUI emulators need the display/session env to actually open a window;
// without this they fail silently. We forward only what's needed.
const GUI_ENV_KEYS = [
  'DISPLAY',
  'WAYLAND_DISPLAY',
  'XAUTHORITY',
  'XDG_RUNTIME_DIR',
  'XDG_SESSION_TYPE',
  'XDG_CURRENT_DESKTOP',
  'XDG_DATA_DIRS',
  'XDG_CONFIG_DIRS',
  'DBUS_SESSION_BUS_ADDRESS',
  'DESKTOP_SESSION',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'PATH',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
] as const;

function guiEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of GUI_ENV_KEYS) {
    const v = process.env[k];
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/** POSIX single-quote escaping: wrap in '…', and close/escape/reopen any
 *  embedded single quote. The only place a shell string is built.
 *  Exported for unit testing — not re-exported via the barrel. */
export function shq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Resolve an emulator to an absolute binary path, or null. */
function resolveEmulator(): string | null {
  const candidates: string[] = [];
  if (terminalCommand) candidates.push(terminalCommand);
  if (process.env.TERMINAL) candidates.push(process.env.TERMINAL);
  candidates.push(...PROBE_LIST);

  for (const c of candidates) {
    // Absolute path that exists → use as-is. Otherwise resolve via PATH.
    if (c.startsWith('/')) {
      if (existsSync(c)) return c;
      continue;
    }
    const found = Bun.which(c);
    if (found) return found;
  }
  return null;
}

/**
 * Build the emulator-specific argv. The inner command is always
 * `bash -lc '<script>'`; emulators differ only in how they accept it:
 *  - direct args:  kitty, foot
 *  - `--`:         gnome-terminal, wezterm (after `start`)
 *  - `-e`:         konsole, alacritty, xterm, x-terminal-emulator, generic
 *  - `-x`:         xfce4-terminal (`-e` there wants a single string)
 */
export function buildArgv(emulatorPath: string, script: string): string[] {
  const inner = ['bash', '-lc', script];
  const name = basename(emulatorPath).replace(/\.wrapper$/, '');

  switch (name) {
    case 'kitty':
    case 'foot':
      return [emulatorPath, ...inner];
    case 'gnome-terminal':
      return [emulatorPath, '--', ...inner];
    case 'wezterm':
      return [emulatorPath, 'start', '--', ...inner];
    case 'xfce4-terminal':
      return [emulatorPath, '-x', ...inner];
    default:
      // konsole, alacritty, xterm, x-terminal-emulator, $TERMINAL, …
      return [emulatorPath, '-e', ...inner];
  }
}

export function launchClaudeTerminal(localPath: string): LaunchResult {
  let dir: string;
  try {
    dir = containedPath(localPathToRoot, localPath);
  } catch (err) {
    return {
      ok: false,
      reason: 'path-missing',
      detail: err instanceof Error ? err.message : String(err),
    };
  }
  if (!existsSync(dir)) {
    return {
      ok: false,
      reason: 'path-missing',
      detail: `directory does not exist: ${dir}`,
    };
  }

  const emulator = resolveEmulator();
  if (!emulator) {
    return {
      ok: false,
      reason: 'no-emulator',
      detail:
        'no terminal emulator found (set terminalCommand or $TERMINAL)',
    };
  }

  // cd in; run claude; when it exits, drop into an interactive shell so the
  // window stays open in that directory. `&&` so a failed cd skips claude;
  // the trailing `exec bash` still gives a usable shell either way.
  const script = `cd ${shq(dir)} && claude; exec bash`;

  try {
    const proc = Bun.spawn({
      cmd: buildArgv(emulator, script),
      cwd: dir,
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
      env: guiEnv(),
      // Survive independently of the CLI: a closed CLI must not kill the
      // editor terminal the user is working in.
      detached: true,
    });
    proc.unref();
    return { ok: true, emulator: basename(emulator) };
  } catch (err) {
    return {
      ok: false,
      reason: 'spawn-failed',
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

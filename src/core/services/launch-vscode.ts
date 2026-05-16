import { existsSync } from 'node:fs';
import { vsCodeWorkspacePath } from '@data';

/**
 * Open the Myaw multi-root workspace in VS Code.
 *
 * `code` runs unprivileged as the user (no PATH-poisoning escalation concern,
 * unlike sudo/systemctl), so it's resolved via `Bun.which`. Launched detached
 * so quitting the CLI doesn't close the editor.
 *
 * Best-effort "already open" detection: if a `code` process referencing this
 * workspace is already running we skip the relaunch. Never throws into the UI.
 */

export type VsCodeResult =
  | { ok: true; skipped: boolean }
  | {
      ok: false;
      reason: 'no-code' | 'workspace-missing' | 'spawn-failed';
      detail: string;
    };

async function workspaceAlreadyOpen(): Promise<boolean> {
  // pgrep is best-effort: if it's absent or errors we just (re)launch — and
  // `code <workspace>` is itself idempotent (it focuses the existing window).
  const pgrep = Bun.which('pgrep');
  if (!pgrep) return false;
  try {
    const proc = Bun.spawn({
      cmd: [pgrep, '-af', '--', 'code'],
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
    });
    const [out] = await Promise.all([
      new Response(proc.stdout).text(),
      proc.exited,
    ]);
    return out.includes(vsCodeWorkspacePath);
  } catch {
    return false;
  }
}

export async function launchVsCode(): Promise<VsCodeResult> {
  if (!existsSync(vsCodeWorkspacePath)) {
    return {
      ok: false,
      reason: 'workspace-missing',
      detail: `workspace file not found: ${vsCodeWorkspacePath}`,
    };
  }

  const code = Bun.which('code');
  if (!code) {
    return {
      ok: false,
      reason: 'no-code',
      detail: 'the `code` CLI is not on PATH',
    };
  }

  if (await workspaceAlreadyOpen()) {
    return { ok: true, skipped: true };
  }

  try {
    const proc = Bun.spawn({
      cmd: [code, vsCodeWorkspacePath],
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
      detached: true,
    });
    proc.unref();
    return { ok: true, skipped: false };
  } catch (err) {
    return {
      ok: false,
      reason: 'spawn-failed',
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

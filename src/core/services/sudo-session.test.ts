import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import {
  SudoAuthError,
  sudoSession,
  systemctlAvailable,
} from './sudo-session';

// These assertions need sudo+systemctl resolvable so runPrivileged gets past
// its availability guard. On the target dev host (Ubuntu+systemd) they are;
// elsewhere the suite skips rather than giving a misleading red.
const present = systemctlAvailable();
const t = present ? test : test.skip;

interface SpawnCapture {
  cmd: string[];
  stdin: unknown;
}

function fakeSpawn(stdout: string, stderr: string, code: number) {
  return spyOn(Bun, 'spawn').mockImplementation(((opts: {
    cmd: string[];
    stdin: unknown;
  }) => {
    captured = { cmd: opts.cmd, stdin: opts.stdin };
    return {
      stdout,
      stderr,
      exited: Promise.resolve(code),
    };
    // Bun.spawn's real signature is broad; the cast keeps the test honest
    // about what runPrivileged actually consumes (cmd, stdin, streams).
  }) as unknown as typeof Bun.spawn);
}

let captured: SpawnCapture | null = null;

afterEach(() => {
  sudoSession.clear();
  captured = null;
});

describe('sudoSession.runPrivileged', () => {
  t('throws SudoAuthError when no password is cached', async () => {
    expect(sudoSession.hasPassword()).toBe(false);
    await expect(sudoSession.runPrivileged(['restart', 'mongod'])).rejects.toBeInstanceOf(
      SudoAuthError,
    );
  });

  t('never puts the password in argv; feeds it on stdin', async () => {
    const spy = fakeSpawn('', '', 0);
    sudoSession.setPassword('hunter2');

    const res = await sudoSession.runPrivileged(['restart', 'mongod']);
    expect(res).toEqual({ code: 0, stdout: '', stderr: '' });

    const { cmd, stdin } = captured!;
    // The password appears in NO argv element.
    expect(cmd.some((a) => a.includes('hunter2'))).toBe(false);
    // Hardened, deterministic flags + explicit end-of-options.
    expect(cmd).toContain('-S');
    expect(cmd).toContain('-k');
    expect(cmd).toContain('--');
    // …and the command is systemctl with our args.
    expect(cmd[cmd.length - 2]).toBe('restart');
    expect(cmd[cmd.length - 1]).toBe('mongod');
    // The secret rides on stdin only, newline-terminated for `sudo -S`.
    const fed = new TextDecoder().decode(stdin as Uint8Array);
    expect(fed).toBe('hunter2\n');

    spy.mockRestore();
  });

  t('a non-zero systemctl exit is returned, not thrown', async () => {
    const spy = fakeSpawn('', 'Failed to restart mongod.service', 1);
    sudoSession.setPassword('pw');
    const res = await sudoSession.runPrivileged(['restart', 'mongod']);
    expect(res.code).toBe(1);
    // Not an auth failure → password stays cached.
    expect(sudoSession.hasPassword()).toBe(true);
    spy.mockRestore();
  });

  t('a wrong password throws SudoAuthError and clears the cache', async () => {
    const spy = fakeSpawn('', 'sudo: 1 incorrect password attempt', 1);
    sudoSession.setPassword('wrong');
    await expect(
      sudoSession.runPrivileged(['start', 'redis-server']),
    ).rejects.toBeInstanceOf(SudoAuthError);
    expect(sudoSession.hasPassword()).toBe(false);
    spy.mockRestore();
  });
});

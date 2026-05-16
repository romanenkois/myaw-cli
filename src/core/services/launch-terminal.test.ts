import { describe, expect, test } from 'bun:test';
import { buildArgv, shq } from './launch-terminal';

describe('shq', () => {
  test('wraps a plain path in single quotes', () => {
    expect(shq('/home/me/myaw-main-api')).toBe(`'/home/me/myaw-main-api'`);
  });

  test('neutralises embedded single quotes (injection defence)', () => {
    // A directory literally named  x'; rm -rf ~ ;'  must not break out.
    const evil = `x'; rm -rf ~ ;'`;
    const quoted = shq(evil);
    expect(quoted).toBe(`'x'\\''; rm -rf ~ ;'\\'''`);
    // The dangerous payload is never an unquoted shell token.
    expect(quoted.startsWith(`'`)).toBe(true);
    expect(quoted.endsWith(`'`)).toBe(true);
  });

  test('leaves spaces inside the quotes (no word splitting)', () => {
    expect(shq('/a b/c')).toBe(`'/a b/c'`);
  });
});

describe('buildArgv', () => {
  const script = `cd '/x' && claude; exec bash`;

  test('gnome-terminal uses -- separator', () => {
    expect(buildArgv('/usr/bin/gnome-terminal', script)).toEqual([
      '/usr/bin/gnome-terminal',
      '--',
      'bash',
      '-lc',
      script,
    ]);
  });

  test('strips the Debian .wrapper suffix when matching family', () => {
    expect(buildArgv('/usr/bin/gnome-terminal.wrapper', script)).toEqual([
      '/usr/bin/gnome-terminal.wrapper',
      '--',
      'bash',
      '-lc',
      script,
    ]);
  });

  test('kitty/foot take the command directly', () => {
    expect(buildArgv('/usr/bin/kitty', script)).toEqual([
      '/usr/bin/kitty',
      'bash',
      '-lc',
      script,
    ]);
    expect(buildArgv('/usr/bin/foot', script)[1]).toBe('bash');
  });

  test('wezterm needs the start subcommand', () => {
    expect(buildArgv('/usr/bin/wezterm', script)).toEqual([
      '/usr/bin/wezterm',
      'start',
      '--',
      'bash',
      '-lc',
      script,
    ]);
  });

  test('xfce4-terminal uses -x (its -e wants a single string)', () => {
    expect(buildArgv('/usr/bin/xfce4-terminal', script)[1]).toBe('-x');
  });

  test('unknown emulators fall back to the -e convention', () => {
    expect(buildArgv('/usr/bin/konsole', script)).toEqual([
      '/usr/bin/konsole',
      '-e',
      'bash',
      '-lc',
      script,
    ]);
    expect(buildArgv('/opt/weird-term', script)[1]).toBe('-e');
  });

  test('the script is always passed as one argv element, never split', () => {
    const argv = buildArgv('/usr/bin/xterm', script);
    expect(argv).toContain(script);
    expect(argv.filter((a) => a === script)).toHaveLength(1);
  });
});

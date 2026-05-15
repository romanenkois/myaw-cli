import { describe, expect, test } from 'bun:test';
import { sanitizeLogText } from './sanitize';

const ESC = '\x1b';

describe('sanitizeLogText', () => {
  test('passes plain ASCII through unchanged', () => {
    expect(sanitizeLogText('hello world')).toBe('hello world');
  });

  test('passes unicode through unchanged', () => {
    expect(sanitizeLogText('café — 日本語')).toBe('café — 日本語');
  });

  test('strips CSI SGR color sequences', () => {
    expect(sanitizeLogText(`${ESC}[31mred${ESC}[0m`)).toBe('red');
  });

  test('strips cursor movement CSI sequences', () => {
    expect(sanitizeLogText(`a${ESC}[2Jb${ESC}[H c`)).toBe('ab c');
  });

  test('strips OSC terminated by BEL (window title injection)', () => {
    expect(sanitizeLogText(`pre${ESC}]0;evil title\x07post`)).toBe('prepost');
  });

  test('strips OSC terminated by ST (ESC backslash)', () => {
    expect(
      sanitizeLogText(
        `pre${ESC}]8;;http://evil/${ESC}\\link${ESC}]8;;${ESC}\\post`,
      ),
    ).toBe('prelinkpost');
  });

  test('strips OSC 52 clipboard write attempts', () => {
    expect(sanitizeLogText(`x${ESC}]52;c;ZXZpbA==\x07y`)).toBe('xy');
  });

  test('strips DCS / SOS / PM / APC sequences', () => {
    expect(sanitizeLogText(`a${ESC}Pdata${ESC}\\b`)).toBe('ab');
    expect(sanitizeLogText(`a${ESC}Xpayload${ESC}\\b`)).toBe('ab');
    expect(sanitizeLogText(`a${ESC}^msg${ESC}\\b`)).toBe('ab');
    expect(sanitizeLogText(`a${ESC}_msg${ESC}\\b`)).toBe('ab');
  });

  test('strips single-char ESC controls (e.g. ESC c full reset)', () => {
    expect(sanitizeLogText(`before${ESC}cafter`)).toBe('beforeafter');
  });

  test('strips ESC with intermediate bytes (e.g. ESC # 8)', () => {
    expect(sanitizeLogText(`a${ESC}#8b`)).toBe('ab');
  });

  test('strips C0 controls but keeps tab and newline', () => {
    expect(sanitizeLogText('a\x01b\x02c')).toBe('abc');
    expect(sanitizeLogText('col1\tcol2')).toBe('col1\tcol2');
    expect(sanitizeLogText('line1\nline2')).toBe('line1\nline2');
  });

  test('strips trailing carriage return', () => {
    expect(sanitizeLogText('hello\r')).toBe('hello');
  });

  test('strips embedded carriage returns', () => {
    expect(sanitizeLogText('a\rb')).toBe('ab');
  });

  test('strips DEL', () => {
    expect(sanitizeLogText('a\x7fb')).toBe('ab');
  });

  test('strips C1 controls', () => {
    expect(sanitizeLogText('a\x9bb')).toBe('ab');
  });

  test('lone trailing ESC is dropped', () => {
    expect(sanitizeLogText(`tail${ESC}`)).toBe('tail');
  });

  test('unterminated OSC consumes the rest of the string', () => {
    // Better safe than passing partial sequences through to the TTY.
    expect(sanitizeLogText(`safe${ESC}]0;no terminator here`)).toBe('safe');
  });

  test('empty input', () => {
    expect(sanitizeLogText('')).toBe('');
  });
});

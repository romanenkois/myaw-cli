import { describe, expect, test } from 'bun:test';
import { parseShow } from './system-service';

describe('parseShow', () => {
  const show = (props: Record<string, string>) =>
    Object.entries(props)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');

  test('active (or reloading) → active', () => {
    expect(parseShow(show({ ActiveState: 'active' }))).toBe('active');
    expect(parseShow(show({ ActiveState: 'reloading' }))).toBe('active');
  });

  test('transitional states map through', () => {
    expect(parseShow(show({ ActiveState: 'activating' }))).toBe('activating');
    expect(parseShow(show({ ActiveState: 'deactivating' }))).toBe(
      'deactivating',
    );
  });

  test('inactive and failed map through', () => {
    expect(parseShow(show({ ActiveState: 'inactive' }))).toBe('inactive');
    expect(parseShow(show({ ActiveState: 'failed' }))).toBe('failed');
  });

  test('LoadState=not-found wins over ActiveState', () => {
    expect(
      parseShow(show({ LoadState: 'not-found', ActiveState: 'inactive' })),
    ).toBe('not-found');
  });

  test('unrecognised / empty input → unknown', () => {
    expect(parseShow('')).toBe('unknown');
    expect(parseShow(show({ ActiveState: 'something-new' }))).toBe('unknown');
  });

  test('tolerates extra properties and CRLF-ish noise', () => {
    expect(
      parseShow(
        'UnitFileState=enabled\nSubState=running\nActiveState=active\n',
      ),
    ).toBe('active');
  });
});

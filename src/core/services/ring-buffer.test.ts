import { describe, expect, test } from 'bun:test';
import { RingBuffer } from './ring-buffer';

describe('RingBuffer', () => {
  test('grows up to capacity without overwriting', () => {
    const b = new RingBuffer<number>(3);
    b.push(1);
    b.push(2);
    b.push(3);
    expect(b.length).toBe(3);
    expect(b.toArray()).toEqual([1, 2, 3]);
  });

  test('overwrites oldest entries past capacity', () => {
    const b = new RingBuffer<number>(3);
    for (const n of [1, 2, 3, 4, 5]) b.push(n);
    expect(b.length).toBe(3);
    expect(b.toArray()).toEqual([3, 4, 5]);
  });

  test('toArray returns insertion order after wraparound', () => {
    const b = new RingBuffer<string>(4);
    for (const s of ['a', 'b', 'c', 'd', 'e', 'f']) b.push(s);
    expect(b.toArray()).toEqual(['c', 'd', 'e', 'f']);
  });

  test('clear resets to empty', () => {
    const b = new RingBuffer<number>(2);
    b.push(1);
    b.push(2);
    b.push(3);
    b.clear();
    expect(b.length).toBe(0);
    expect(b.toArray()).toEqual([]);
    b.push(9);
    expect(b.toArray()).toEqual([9]);
  });

  test('capacity 1 keeps only the latest', () => {
    const b = new RingBuffer<number>(1);
    b.push(1);
    b.push(2);
    b.push(3);
    expect(b.toArray()).toEqual([3]);
  });

  test('toArray returns a copy, not a live view', () => {
    const b = new RingBuffer<number>(3);
    b.push(1);
    const snap = b.toArray();
    b.push(2);
    expect(snap).toEqual([1]);
  });
});

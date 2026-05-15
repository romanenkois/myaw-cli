export class RingBuffer<T> {
  private items: T[] = [];
  private start = 0;

  constructor(public readonly capacity: number) {}

  push(item: T): void {
    if (this.items.length < this.capacity) {
      this.items.push(item);
    } else {
      this.items[this.start] = item;
      this.start = (this.start + 1) % this.capacity;
    }
  }

  get length(): number {
    return this.items.length;
  }

  toArray(): T[] {
    if (this.items.length < this.capacity) return this.items.slice();
    const out: T[] = new Array(this.items.length);
    for (let i = 0; i < this.items.length; i++) {
      out[i] = this.items[(this.start + i) % this.capacity]!;
    }
    return out;
  }

  clear(): void {
    this.items = [];
    this.start = 0;
  }
}

import { describe, it, expect } from '@jest/globals';
import { SlidingWindowLimiter } from './sliding-window';

describe('SlidingWindowLimiter', () => {
  it('allows up to the limit then blocks, then recovers after the window', () => {
    const l = new SlidingWindowLimiter(3, 1000);
    expect([1, 2, 3].map(() => l.allow('a', 0))).toEqual([true, true, true]);
    expect(l.allow('a', 500)).toBe(false);
    expect(l.allow('a', 1001)).toBe(true);
  });
  it('isolates keys', () => {
    const l = new SlidingWindowLimiter(1, 1000);
    expect(l.allow('a', 0)).toBe(true);
    expect(l.allow('b', 0)).toBe(true);
    expect(l.allow('a', 1)).toBe(false);
  });
  it('caps the number of tracked keys', () => {
    const l = new SlidingWindowLimiter(1, 1000, 2);
    l.allow('a', 0); l.allow('b', 0); l.allow('c', 0);
    expect(l.allow('a', 1)).toBe(true); // evicted
  });
});

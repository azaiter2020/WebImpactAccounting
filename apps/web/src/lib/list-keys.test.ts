import { describe, expect, it } from 'vitest';
import { nextIndex } from './list-keys';

describe('nextIndex', () => {
  it('goes along a row and round its ends', () => {
    expect(nextIndex('ArrowRight', 0, 3, 'row')).toBe(1);
    expect(nextIndex('ArrowRight', 2, 3, 'row')).toBe(0);
    expect(nextIndex('ArrowLeft', 0, 3, 'row')).toBe(2);
    expect(nextIndex('Home', 2, 3, 'row')).toBe(0);
    expect(nextIndex('End', 0, 3, 'row')).toBe(2);
  });

  it('follows the reading direction', () => {
    expect(nextIndex('ArrowLeft', 0, 3, 'row', true)).toBe(1);
    expect(nextIndex('ArrowRight', 0, 3, 'row', true)).toBe(2);
  });

  it('goes up and down a menu, starting at either end', () => {
    expect(nextIndex('ArrowDown', -1, 5, 'column')).toBe(0);
    expect(nextIndex('ArrowUp', -1, 5, 'column')).toBe(4);
    expect(nextIndex('ArrowUp', 2, 5, 'column')).toBe(1);
  });

  it('leaves other keys alone', () => {
    expect(nextIndex('Tab', 0, 3, 'row')).toBeNull();
    expect(nextIndex('ArrowDown', 0, 3, 'row')).toBeNull();
    expect(nextIndex('ArrowRight', 0, 3, 'column')).toBeNull();
    expect(nextIndex('ArrowRight', 0, 0, 'row')).toBeNull();
  });
});

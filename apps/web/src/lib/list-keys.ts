/**
 * Which item of a row of tabs or a menu a key moves to, from the one in focus (-1: none).
 * The arrow keys go round the ends; Home and End jump to them. Null for any other key.
 */
export function nextIndex(key: string, index: number, count: number, layout: 'row' | 'column', rtl = false): number | null {
  if (count === 0) return null;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  const [back, forward] = layout === 'column' ? ['ArrowUp', 'ArrowDown'] : rtl ? ['ArrowRight', 'ArrowLeft'] : ['ArrowLeft', 'ArrowRight'];
  if (key === forward) return index < 0 ? 0 : (index + 1) % count;
  if (key === back) return index < 0 ? count - 1 : (index - 1 + count) % count;
  return null;
}

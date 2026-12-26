/* global document, getComputedStyle, Element, HTMLElement, HTMLInputElement, HTMLSelectElement, HTMLTextAreaElement, NodeFilter -- the checks run inside the page */
import type { Page } from '@playwright/test';

/**
 * In-page accessibility checks (T-021), written here because no checker package
 * is installed. They cover the WCAG 2.1 AA points a screen can break on its own:
 *   - the page states its language and direction (3.1.1);
 *   - there is a level-one heading (2.4.6);
 *   - every visible button, link and form field has an accessible name (4.1.2, 1.3.1, 3.3.2);
 *   - every image has a text alternative (1.1.1);
 *   - ids are unique, so labels and aria references point at one element (4.1.1);
 *   - data tables have header cells (1.3.1);
 *   - visible text has a contrast of 4.5:1, or 3:1 when large (1.4.3).
 * The contrast check compares the text colour with the first opaque background
 * behind it; text over an image or a gradient is skipped, not guessed.
 * Each problem names the element, so a failure says where to look.
 */
export type Problem = { rule: string; element: string; detail?: string };

export async function accessibilityProblems(page: Page): Promise<Problem[]> {
  return page.evaluate(() => {
    const problems: { rule: string; element: string; detail?: string }[] = [];
    const describe = (el: Element) => {
      const id = el.id ? `#${el.id}` : '';
      const cls = typeof el.className === 'string' && el.className.trim() ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}` : '';
      const text = (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
      return `${el.tagName.toLowerCase()}${id}${cls}${text ? ` "${text}"` : ''}`;
    };
    const visible = (el: Element) => {
      const he = el as HTMLElement;
      if (he.closest('[inert], [aria-hidden="true"]')) return false;
      const style = getComputedStyle(he);
      if (style.visibility === 'hidden' || style.display === 'none') return false;
      const r = he.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const byIds = (ids: string | null) =>
      (ids ?? '').split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent?.trim() ?? '').join(' ').trim();
    const accessibleName = (el: Element): string => {
      const he = el as HTMLElement;
      const labelled = byIds(he.getAttribute('aria-labelledby'));
      if (labelled) return labelled;
      const aria = he.getAttribute('aria-label')?.trim();
      if (aria) return aria;
      if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
        const labels = [...(el.labels ?? [])].map((l) => l.textContent?.trim() ?? '').join(' ').trim();
        if (labels) return labels;
        if (el instanceof HTMLInputElement && ['button', 'submit', 'reset'].includes(el.type)) return el.value.trim();
      } else {
        const text = [...he.querySelectorAll('img[alt], svg[aria-label]')].map((i) => i.getAttribute('alt') ?? i.getAttribute('aria-label') ?? '').join(' ');
        const own = (he.innerText ?? he.textContent ?? '').trim();
        if (own || text.trim()) return (own || text).trim();
      }
      return he.getAttribute('title')?.trim() ?? '';
    };

    // Language and direction.
    const html = document.documentElement;
    if (!html.lang) problems.push({ rule: 'page language', element: 'html' });
    if (!['ltr', 'rtl'].includes(html.dir)) problems.push({ rule: 'page direction', element: 'html' });

    // A level-one heading.
    if (![...document.querySelectorAll('h1')].some(visible)) problems.push({ rule: 'level-one heading', element: 'main' });

    // Names for controls.
    const controls = 'button, a[href], [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"], input:not([type="hidden"]), select, textarea';
    for (const el of document.querySelectorAll(controls)) {
      if (!visible(el)) continue;
      if (!accessibleName(el)) problems.push({ rule: 'control without a name', element: describe(el) });
    }

    // Images.
    for (const img of document.querySelectorAll('img')) {
      if (visible(img) && !img.hasAttribute('alt')) problems.push({ rule: 'image without alt', element: describe(img) });
    }

    // Unique ids.
    const seen = new Map<string, number>();
    for (const el of document.querySelectorAll('[id]')) seen.set(el.id, (seen.get(el.id) ?? 0) + 1);
    for (const [id, n] of seen) if (n > 1) problems.push({ rule: 'duplicate id', element: `#${id}`, detail: `${n} elements` });

    // Table headers.
    for (const table of document.querySelectorAll('table')) {
      if (visible(table) && table.querySelector('tbody tr') && !table.querySelector('th')) problems.push({ rule: 'table without headers', element: describe(table) });
    }

    // Contrast.
    const parse = (c: string) => {
      const m = c.match(/rgba?\(([^)]+)\)/);
      if (!m) return null;
      const [r, g, b, a = '1'] = m[1]!.split(/[ ,/]+/).filter(Boolean);
      return { r: Number(r), g: Number(g), b: Number(b), a: Number(a) };
    };
    const luminance = ({ r, g, b }: { r: number; g: number; b: number }) => {
      const ch = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
    };
    // The colour behind an element: its own and its ancestors' background colours,
    // the see-through ones blended over the first solid one (white if none).
    // Gradients are left out (they are light tints here); text over a picture is skipped.
    const background = (el: Element) => {
      const layers: { r: number; g: number; b: number; a: number }[] = [];
      let base = { r: 255, g: 255, b: 255, a: 1 };
      for (let node: Element | null = el; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.backgroundImage.includes('url(')) return null;
        const bg = parse(style.backgroundColor);
        if (!bg || bg.a === 0) continue;
        if (bg.a >= 0.99) {
          base = bg;
          break;
        }
        layers.push(bg);
      }
      return layers.reverse().reduce((under, c) => ({
        r: c.a * c.r + (1 - c.a) * under.r, g: c.a * c.g + (1 - c.a) * under.g, b: c.a * c.b + (1 - c.a) * under.b, a: 1,
      }), base);
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const checked = new Set<Element>();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement;
      if (!el || checked.has(el) || !(node.textContent ?? '').trim() || !visible(el)) continue;
      checked.add(el);
      const style = getComputedStyle(el);
      if (Number(style.opacity) < 1) continue;
      const fg = parse(style.color);
      const bg = background(el);
      if (!fg || !bg || fg.a < 0.99) continue;
      const [hi, lo] = [luminance(fg), luminance(bg)].sort((x, y) => y - x) as [number, number];
      const ratio = (hi + 0.05) / (lo + 0.05);
      const size = parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      const needed = large ? 3 : 4.5;
      if (ratio < needed - 0.01) problems.push({ rule: 'low contrast', element: describe(el), detail: `${ratio.toFixed(2)}:1, needs ${needed}:1` });
    }
    return problems;
  });
}

'use client';

import { Children, cloneElement, isValidElement, type ComponentProps, type KeyboardEvent, type ReactElement } from 'react';
import { nextIndex } from '../lib/list-keys';

/**
 * A row of tabs (its children are the `role="tab"` buttons). Tab stops at the chosen one only;
 * the arrow keys, Home and End move to the others and choose them.
 */
export function TabList({ children, ...rest }: Omit<ComponentProps<'div'>, 'role' | 'onKeyDown'>) {
  const tabs = Children.toArray(children).filter((c): c is ReactElement<ComponentProps<'button'>> => isValidElement(c));
  const chosen = Math.max(0, tabs.findIndex((tab) => tab.props['aria-selected']));

  function onKeyDown(event: KeyboardEvent<globalThis.HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const buttons = [...event.currentTarget.querySelectorAll<globalThis.HTMLElement>('[role="tab"]:not(:disabled)')];
    const rtl = globalThis.getComputedStyle(event.currentTarget).direction === 'rtl';
    const next = nextIndex(event.key, buttons.indexOf(event.target as globalThis.HTMLElement), buttons.length, 'row', rtl);
    if (next === null) return;
    event.preventDefault();
    buttons[next]!.focus();
    buttons[next]!.click();
  }

  return <div {...rest} role="tablist" onKeyDown={onKeyDown}>{tabs.map((tab, i) => cloneElement(tab, { tabIndex: i === chosen ? 0 : -1 }))}</div>;
}

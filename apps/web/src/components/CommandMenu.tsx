'use client';

import { CornerDownLeft, Search } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type ComponentRef, type KeyboardEvent } from 'react';
import { searchScreens, type NavSection } from '../lib/navigation';
import { samePage } from './AppLink';
import { useLocale } from './LocaleProvider';

/**
 * "Go to" search over the screens the user can open: the header's search
 * button, or Ctrl+K / ⌘K anywhere. Arrow keys move, Enter opens, Esc closes.
 */
export function CommandMenu({ sections }: { sections: readonly NavSection[] }) {
  const dialogRef = useRef<ComponentRef<'dialog'>>(null);
  const inputRef = useRef<ComponentRef<'input'>>(null);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const { locale, t } = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const matches = useMemo(() => searchScreens(sections, query, locale), [sections, query, locale]);

  function open() {
    setQuery('');
    setSelected(0);
    dialogRef.current?.showModal();
    inputRef.current?.focus();
  }

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (dialogRef.current?.open) dialogRef.current.close(); else open();
      }
    };
    globalThis.addEventListener('keydown', onKey);
    return () => globalThis.removeEventListener('keydown', onKey);
  }, []);

  function go(index: number) {
    const match = matches[index];
    if (!match) return;
    if (samePage(match.link.href, pathname)) { globalThis.location.assign(match.link.href); return; }
    dialogRef.current?.close();
    router.push(match.link.href);
  }

  function onInputKey(event: KeyboardEvent) {
    if (event.key === 'ArrowDown') { event.preventDefault(); setSelected((i) => Math.min(i + 1, matches.length - 1)); }
    if (event.key === 'ArrowUp') { event.preventDefault(); setSelected((i) => Math.max(i - 1, 0)); }
    if (event.key === 'Enter') { event.preventDefault(); go(selected); }
  }

  // Keep the highlighted result in view.
  const listRef = useRef<ComponentRef<'ul'>>(null);
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const isMac = typeof globalThis.navigator !== 'undefined' && /Mac|iPhone|iPad/.test(globalThis.navigator.platform);

  return (
    <>
      <button type="button" className="header-search" onClick={open} aria-label={t('search.button')} aria-haspopup="dialog">
        <Search size={16} aria-hidden="true" />
        <span>{t('search.button')}</span>
        <kbd suppressHydrationWarning>{isMac ? '⌘' : 'Ctrl'} K</kbd>
      </button>

      <dialog ref={dialogRef} className="command-menu" aria-label={t('search.dialog')}
        onClick={(event) => { if (event.target === dialogRef.current) dialogRef.current?.close(); }}>
        <div className="command-input">
          <Search size={18} aria-hidden="true" />
          <input ref={inputRef} type="text" placeholder={t('search.placeholder')} value={query} autoComplete="off"
            role="combobox" aria-expanded="true" aria-controls="command-results" aria-activedescendant={matches[selected] ? `cmd-${matches[selected]!.link.key}` : undefined}
            onChange={(event) => { setQuery(event.target.value); setSelected(0); }} onKeyDown={onInputKey} />
          <kbd>Esc</kbd>
        </div>
        {matches.length === 0
          ? <p className="command-empty">{t('search.none', { query })}</p>
          : (
            <ul id="command-results" role="listbox" ref={listRef} className="command-results">
              {matches.map((match, index) => {
                const Icon = match.link.icon;
                return (
                  <li key={match.link.key} id={`cmd-${match.link.key}`} role="option" aria-selected={index === selected}
                    onMouseMove={() => setSelected(index)} onClick={() => go(index)}>
                    <span className="command-icon"><Icon size={16} aria-hidden="true" /></span>
                    <span className="command-label">{match.label}</span>
                    <span className="command-section">{match.section}</span>
                    {index === selected && <CornerDownLeft size={14} aria-hidden="true" className="command-enter" />}
                  </li>
                );
              })}
            </ul>
          )}
        <div className="command-foot"><span><kbd>↑</kbd><kbd>↓</kbd> {t('search.move')}</span><span><kbd>Enter</kbd> {t('search.open')}</span></div>
      </dialog>
    </>
  );
}

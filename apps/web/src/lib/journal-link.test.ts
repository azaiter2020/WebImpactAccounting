import { describe, expect, it } from 'vitest';
import { linkedJournal } from './journal-link';

describe('linkedJournal', () => {
  const id = '66bfbe14-4331-47f9-93e5-bc8becfbb7dd';
  const of = (href: string) => linkedJournal(href, 'https://erp.example');

  it('finds the journal a link names', () => {
    expect(of(`/journals?id=${id}`)).toBe(id);
    expect(of(`https://erp.example/journals?id=${id}`)).toBe(id);
  });

  it('leaves other links alone', () => {
    for (const href of ['/journals', '/journals?id=x', `/journals/print?id=${id}`, `/journals/recurring?id=${id}`, `https://other.example/journals?id=${id}`, 'mailto:a@b.c', '']) {
      expect(of(href)).toBeNull();
    }
  });
});

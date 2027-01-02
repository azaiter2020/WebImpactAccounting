/** The journal a link of this app opens (/journals?id=…), or null for any other link. */
export function linkedJournal(href: string, origin: string): string | null {
  const url = globalThis.URL.canParse(href, origin) ? new globalThis.URL(href, origin) : null;
  if (!url || url.origin !== origin || url.pathname !== '/journals') return null;
  const id = url.searchParams.get('id');
  return id && /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}

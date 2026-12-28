'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ComponentProps } from 'react';

/** Whether an address of the app is on the screen already shown (only its query or hash may differ). */
export const samePage = (href: string, pathname: string | null) => href.split(/[?#]/)[0] === pathname;

/**
 * A link to another screen, without loading the app again. A link to the screen already shown
 * does load it: a screen reads what its address asks for once, when it opens.
 */
export function AppLink({ href, ...rest }: Omit<ComponentProps<typeof Link>, 'href' | 'prefetch'> & { href: string }) {
  const pathname = usePathname();
  return samePage(href, pathname) ? <a href={href} {...rest} /> : <Link href={href} prefetch={false} {...rest} />;
}

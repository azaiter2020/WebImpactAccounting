import { useSyncExternalStore } from 'react';
import { localToday } from './periods';

const subscribe = () => () => {};

/**
 * Today's date (YYYY-MM-DD) in the reader's time zone. Empty while the page is
 * rendered on the server: the server's date can differ (another time zone, or
 * past midnight), and a different date in the page breaks hydration.
 */
export function useToday(): string {
  return useSyncExternalStore(subscribe, () => localToday(new Date()), () => '');
}

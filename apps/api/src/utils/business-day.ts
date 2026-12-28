/**
 * The day it is where the companies are, for a date nobody typed ("as of today"). The UTC day is
 * still yesterday in Beirut until 02:00 or 03:00. Companies have no time zone of their own yet;
 * users default to the same one.
 */
export const BUSINESS_TIME_ZONE = 'Asia/Beirut';

// en-CA writes dates as YYYY-MM-DD.
const day = new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });

export const businessToday = (now: Date = new Date()): string => day.format(now);

/** The same day in SQL. */
export const BUSINESS_TODAY_SQL = `(now() AT TIME ZONE '${BUSINESS_TIME_ZONE}')::date`;

/**
 * An amount in words, as printed on vouchers and invoices ("Only … only",
 * «فقط … لا غير»), in English or Arabic.
 *
 * The Arabic follows the usual rules for writing amounts out (تفقيط): numbers
 * 3–10 take the opposite gender to the counted noun, 11–99 take it singular and
 * accusative, 100 and above singular; a thousand/million directly before the
 * currency is in construct (ألفا ليرة، خمسون ألف ليرة). It is a first draft for
 * the Arabic reviewer, like the rest of the Arabic wording (T-024).
 *
 * Shared: the web prints it on its pages (apps/web lib/amount-words.ts re-exports it) and the API
 * on the PDFs it makes, so both say the same.
 */
/** The languages it writes in. */
export type WordsLocale = 'en' | 'ar';

type Gender = 'm' | 'f';
/** A counted noun's forms: one, two (and two directly before a noun), 3–10, 11–99. */
type Noun = { gender: Gender; one: string; two: string; plural: string; accusative: string };
type Money = { unit: Noun; subunit: Noun | null; en: { one: string; many: string; subOne?: string; subMany?: string } };

const CURRENCIES: Record<string, Money> = {
  LBP: {
    unit: { gender: 'f', one: 'ليرة لبنانية', two: 'ليرتان لبنانيتان', plural: 'ليرات لبنانية', accusative: 'ليرة لبنانية' },
    subunit: { gender: 'm', one: 'قرش', two: 'قرشان', plural: 'قروش', accusative: 'قرشاً' },
    en: { one: 'Lebanese pound', many: 'Lebanese pounds', subOne: 'piastre', subMany: 'piastres' },
  },
  USD: {
    unit: { gender: 'm', one: 'دولار أمريكي', two: 'دولاران أمريكيان', plural: 'دولارات أمريكية', accusative: 'دولاراً أمريكياً' },
    subunit: { gender: 'm', one: 'سنت', two: 'سنتان', plural: 'سنتات', accusative: 'سنتاً' },
    en: { one: 'US dollar', many: 'US dollars', subOne: 'cent', subMany: 'cents' },
  },
  EUR: {
    unit: { gender: 'm', one: 'يورو', two: 'يوروان', plural: 'يورو', accusative: 'يورو' },
    subunit: { gender: 'm', one: 'سنت', two: 'سنتان', plural: 'سنتات', accusative: 'سنتاً' },
    en: { one: 'euro', many: 'euros', subOne: 'cent', subMany: 'cents' },
  },
};

/** Whole units and hundredths (rounded half up), from an amount string such as "1500000.0000". */
export function splitAmount(amount: string): { whole: bigint; cents: number } | null {
  const match = /^-?(\d+)(?:\.(\d*))?$/.exec(amount.trim().replace(/,/g, ''));
  if (!match) return null;
  const fraction = (match[2] ?? '').padEnd(3, '0');
  let whole = BigInt(match[1]!);
  let cents = Number(fraction.slice(0, 2)) + (Number(fraction[2]) >= 5 ? 1 : 0);
  if (cents === 100) {
    whole += 1n;
    cents = 0;
  }
  return { whole, cents };
}

/** Groups of three digits, lowest first. */
function groups(value: bigint): number[] {
  const out: number[] = [];
  let rest = value;
  do {
    out.push(Number(rest % 1000n));
    rest /= 1000n;
  } while (rest > 0n);
  return out;
}

// ---------------- English ----------------

const EN_ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const EN_SCALES = ['', 'thousand', 'million', 'billion', 'trillion', 'quadrillion'];

function enBelow1000(n: number): string {
  const parts: string[] = [];
  if (n >= 100) parts.push(`${EN_ONES[Math.floor(n / 100)]} hundred`);
  const r = n % 100;
  if (r > 0 && r < 20) parts.push(EN_ONES[r]!);
  else if (r >= 20) parts.push(EN_TENS[Math.floor(r / 10)] + (r % 10 ? `-${EN_ONES[r % 10]}` : ''));
  return parts.join(' ');
}

export function englishNumber(value: bigint): string {
  if (value === 0n) return 'zero';
  const parts = groups(value)
    .map((n, i) => (n === 0 ? '' : `${enBelow1000(n)}${EN_SCALES[i] ? ` ${EN_SCALES[i]}` : ''}`))
    .filter(Boolean)
    .reverse();
  return parts.join(' ');
}

function english(whole: bigint, cents: number, currency: string): string {
  const money = CURRENCIES[currency];
  const unit = money ? (whole === 1n ? money.en.one : money.en.many) : currency;
  let text = `${englishNumber(whole)} ${unit}`;
  if (cents > 0) {
    text += money?.en.subOne
      ? ` and ${englishNumber(BigInt(cents))} ${cents === 1 ? money.en.subOne : money.en.subMany}`
      : ` and ${String(cents).padStart(2, '0')}/100`;
  }
  return `${text.charAt(0).toUpperCase()}${text.slice(1)} only`;
}

// ---------------- Arabic ----------------

// The number's form for a masculine counted noun (ثلاثة دولارات) and a feminine one (ثلاث ليرات).
const AR_ONES: Record<Gender, string[]> = {
  m: ['', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة', 'عشرة'],
  f: ['', 'واحدة', 'اثنتان', 'ثلاث', 'أربع', 'خمس', 'ست', 'سبع', 'ثماني', 'تسع', 'عشر'],
};
const AR_TEENS: Record<Gender, string[]> = {
  m: ['', 'أحد عشر', 'اثنا عشر', 'ثلاثة عشر', 'أربعة عشر', 'خمسة عشر', 'ستة عشر', 'سبعة عشر', 'ثمانية عشر', 'تسعة عشر'],
  f: ['', 'إحدى عشرة', 'اثنتا عشرة', 'ثلاث عشرة', 'أربع عشرة', 'خمس عشرة', 'ست عشرة', 'سبع عشرة', 'ثماني عشرة', 'تسع عشرة'],
};
const AR_TENS = ['', '', 'عشرون', 'ثلاثون', 'أربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تسعون'];
const AR_HUNDREDS = ['', 'مئة', 'مئتان', 'ثلاثمئة', 'أربعمئة', 'خمسمئة', 'ستمئة', 'سبعمئة', 'ثمانمئة', 'تسعمئة'];
// Thousand, million…: masculine nouns.
const AR_SCALES: Noun[] = [
  { gender: 'm', one: 'ألف', two: 'ألفان', plural: 'آلاف', accusative: 'ألفاً' },
  { gender: 'm', one: 'مليون', two: 'مليونان', plural: 'ملايين', accusative: 'مليوناً' },
  { gender: 'm', one: 'مليار', two: 'ملياران', plural: 'مليارات', accusative: 'ملياراً' },
  { gender: 'm', one: 'تريليون', two: 'تريليونان', plural: 'تريليونات', accusative: 'تريليوناً' },
  { gender: 'm', one: 'كوادريليون', two: 'كوادريليونان', plural: 'كوادريليونات', accusative: 'كوادريليوناً' },
];

/** 1–999 for a counted noun of this gender. `construct`: directly before the noun (مئتا). */
function arBelow1000(n: number, gender: Gender, construct = false): string {
  const parts: string[] = [];
  const h = Math.floor(n / 100);
  const r = n % 100;
  if (h > 0) parts.push(h === 2 && r === 0 && construct ? 'مئتا' : AR_HUNDREDS[h]!);
  if (r > 0) {
    if (r <= 10) parts.push(AR_ONES[gender][r]!);
    else if (r < 20) parts.push(AR_TEENS[gender][r - 10]!);
    else {
      const unit = r % 10;
      const one = unit === 1 && gender === 'f' ? 'إحدى' : AR_ONES[gender][unit]!;
      parts.push(unit ? `${one} و${AR_TENS[Math.floor(r / 10)]}` : AR_TENS[Math.floor(r / 10)]!);
    }
  }
  return parts.join(' و');
}

/** `n` of a noun. `final`: nothing follows (else the noun is in construct before what does). */
function arCounted(n: number, noun: Noun, final: boolean): string {
  const two = final ? noun.two : noun.two.replace(/ان$/, 'ا').replace(/ان /, 'ا ');
  if (n === 1) return noun.one;
  if (n === 2) return two;
  const r = n % 100;
  if (n <= 10) return `${AR_ONES[noun.gender][n]} ${noun.plural}`;
  // 101, 102, 201…: «مئة ألف وألف».
  if (r === 1 || r === 2) return `${arBelow1000(n - r, noun.gender, true)} ${noun.one} و${r === 1 ? noun.one : two}`;
  const words = arBelow1000(n, noun.gender, r === 0);
  if (r >= 3 && r <= 10) return `${words} ${noun.plural}`;
  if (r >= 11) return `${words} ${final ? noun.accusative : noun.one}`;
  return `${words} ${noun.one}`;
}

/** A whole amount of a noun: higher groups counted in thousands/millions, then the noun itself. */
function arAmount(value: bigint, noun: Noun): string {
  if (value === 0n) return `صفر ${noun.one}`;
  const all = groups(value);
  const units = all[0]!;
  const higher = all.slice(1);
  const lowestHigher = higher.findIndex((n) => n > 0);
  const parts = higher
    .map((n, i) => (n === 0 ? '' : arCounted(n, AR_SCALES[i]!, units > 0 || i !== lowestHigher)))
    .filter(Boolean)
    .reverse();
  if (units === 0) return `${parts.join(' و')} ${noun.one}`;
  if (parts.length === 0) {
    if (units === 1) return `${noun.one} ${noun.gender === 'f' ? 'واحدة' : 'واحد'}`;
    if (units === 2) return noun.two;
    return arCounted(units, noun, true);
  }
  // After thousands: «ألف وليرة لبنانية واحدة», «ألف وخمسة دولارات».
  const r = units % 100;
  const counted = units === 1
    ? `${noun.one} ${noun.gender === 'f' ? 'واحدة' : 'واحد'}`
    : units === 2
      ? noun.two
      : r === 1 || r === 2
      ? `${arBelow1000(units, noun.gender)} ${noun.one}`
      : arCounted(units, noun, true);
  return `${parts.join(' و')} و${counted}`;
}

function arabic(whole: bigint, cents: number, currency: string): string {
  const money = CURRENCIES[currency];
  const unit: Noun = money?.unit ?? { gender: 'm', one: currency, two: currency, plural: currency, accusative: currency };
  let text = arAmount(whole, unit);
  if (cents > 0) text += money?.subunit ? ` و${arAmount(BigInt(cents), money.subunit)}` : ` و${String(cents).padStart(2, '0')}/100`;
  return `فقط ${text} لا غير`;
}

/** The amount in words, or null when it is not a number. Negative amounts are spelled without the sign. */
export function amountInWords(amount: string, currency: string, locale: WordsLocale = 'en'): string | null {
  const parts = splitAmount(amount);
  if (!parts) return null;
  return locale === 'ar' ? arabic(parts.whole, parts.cents, currency) : english(parts.whole, parts.cents, currency);
}

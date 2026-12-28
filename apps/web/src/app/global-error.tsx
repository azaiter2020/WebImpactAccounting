'use client';

import { useEffect, useState } from 'react';
import { dirOf, loadArabic, LOCALE_COOKIE, localeOr, translate, type Locale } from '../lib/i18n';
import './globals.css';

/** The last resort: the frame around every page failed, so this one brings its own document and reads the language itself. */
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const [locale, setLocale] = useState<Locale>('en');
  useEffect(() => {
    const cookie = globalThis.document.cookie.split('; ').find((c) => c.startsWith(`${LOCALE_COOKIE}=`));
    const chosen = localeOr(cookie?.slice(LOCALE_COOKIE.length + 1));
    if (chosen === 'ar') void loadArabic().then((loaded) => { if (loaded) setLocale('ar'); });
  }, []);
  return (
    <html lang={locale} dir={dirOf(locale)}>
      <body>
        <main className="auth-main">
          <div className="auth-card">
            <h1>{translate(locale, 'fault.errorTitle')}</h1>
            <p className="lead" role="alert">{translate(locale, 'fault.errorText')}</p>
            <button type="button" className="button block" onClick={reset}>{translate(locale, 'fault.tryAgain')}</button>
          </div>
        </main>
      </body>
    </html>
  );
}

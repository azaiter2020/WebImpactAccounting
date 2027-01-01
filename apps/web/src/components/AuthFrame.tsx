'use client';

import { ArrowLeftRight, BookOpen, Check, Languages, Moon, ShieldCheck, Sun } from 'lucide-react';
import type { ReactNode } from 'react';
import { BrandMark } from './BrandMark';
import { useLocale } from './LocaleProvider';
import { useTheme } from './ThemeProvider';

/** The signed-out pages' frame: the product panel beside a card (sign-in, forgot and reset password). */
export function AuthFrame({ children }: { children: ReactNode }) {
  const { locale, setLocale, t } = useLocale();
  const { theme, switchTheme } = useTheme();
  return (
    <main className="auth">
      <aside className="auth-aside" aria-hidden="true">
        <div className="brand">
          <BrandMark />
          <span>Impact Accounting System<small>{t('brand.tagline')}</small></span>
        </div>
        <div className="auth-pitch">
          <span className="auth-eyebrow">{t('signIn.eyebrow')}</span>
          <h2>{t('signIn.pitchTitle')}</h2>
          <p>{t('signIn.pitch')}</p>
          {/* An illustration of the product, not data. */}
          <div className="auth-preview">
            <div className="auth-preview-head">
              <span className="dots"><i /><i /><i /></span>
              <span>{t('signIn.previewTitle')}</span>
              <span className="auth-preview-pill"><Check size={12} /> {t('signIn.previewBalanced')}</span>
            </div>
            {([['signIn.previewAssets', 82], ['signIn.previewLiabilities', 46], ['signIn.previewEquity', 36], ['signIn.previewRevenue', 64], ['signIn.previewExpenses', 41]] as const).map(([label, width]) => (
              <div key={label} className="auth-preview-row">
                <span>{t(label)}</span>
                <span className="bar"><span style={{ width: `${width}%` }} /></span>
              </div>
            ))}
          </div>
          <ul className="auth-features">
            <li><BookOpen size={18} /><span><strong>{t('signIn.feature1Title')}</strong>{t('signIn.feature1')}</span></li>
            <li><ArrowLeftRight size={18} /><span><strong>{t('signIn.feature2Title')}</strong>{t('signIn.feature2')}</span></li>
            <li><ShieldCheck size={18} /><span><strong>{t('signIn.feature3Title')}</strong>{t('signIn.feature3')}</span></li>
          </ul>
        </div>
        <div className="auth-foot">© {new Date().getFullYear()} Impact Accounting System · {t('brand.tagline')}</div>
      </aside>

      <section className="auth-main">
        <div className="auth-choices">
          <button type="button" className="auth-language" lang={locale === 'en' ? 'ar' : 'en'} title={t('language.switch')}
            onClick={() => setLocale(locale === 'en' ? 'ar' : 'en')}>
            <Languages size={16} aria-hidden="true" /> {t('language.other')}
          </button>
          <button type="button" className="auth-language" onClick={switchTheme}>
            {theme === 'dark' ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />} {t(theme === 'dark' ? 'theme.light' : 'theme.dark')}
          </button>
        </div>
        <div className="auth-mobile-brand" aria-hidden="true">
          <BrandMark />
          <strong>Impact Accounting System</strong>
        </div>
        <div className="auth-card">{children}</div>
      </section>
    </main>
  );
}

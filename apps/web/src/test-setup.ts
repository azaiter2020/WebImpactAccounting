import { loadArabic } from './lib/i18n';

// The app fetches the Arabic text when someone uses it (LocaleProvider); tests read both languages.
await loadArabic();

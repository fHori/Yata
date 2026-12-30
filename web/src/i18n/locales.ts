// The languages Yata comes in. To add one, see docs/CONTRIBUTING.md.
import { en } from './en';
import type { Locale } from './i18n';

/** By BCP 47 tag, each named in its own language. */
export const LOCALES: Record<string, { name: string; messages: Locale }> = {
  en: { name: 'English', messages: en },
};

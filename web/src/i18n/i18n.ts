// i18n/i18n.ts — the page's texts in the user's language.
//
//   tr('key', { name })      plain text. Escape it with esc() in markup, as
//                           any other string.
//   tn('key', n, { name })  the same for a count: picks key.one, key.other or
//                           whichever form the language has. {n} is the count.
//   th('key', { name })     markup, already safe: the message and its values
//                           are escaped, and only bare <b>, <strong>, <em>,
//                           <code> and <br> are let through.
//
// The language is settled when boot has the settings, so call these while
// drawing, never in a constant filled as the module loads.
import { en } from './en';
import { LOCALES } from './locales';
import { esc } from '../utils/format';
import { localStore } from '../utils/storage';

export type MessageKey = keyof typeof en;
type PluralBase<K> = K extends `${infer B}.other` ? B : never;
export type PluralKey = PluralBase<MessageKey>;
/** A translation. Languages may add the plural forms English lacks. */
export type Locale = { [K in MessageKey | `${PluralKey}.${Intl.LDMLPluralRule}`]?: string };

type Names<S extends string> = S extends `${string}{${infer N}}${infer Rest}` ? N | Names<Rest> : never;
type Value = string | number;
/** The values a message needs, read from the English text. */
type Args<S extends string> = [Names<S>] extends [never] ? [] : [values: Record<Names<S>, Value>];
type PluralArgs<K extends PluralKey> =
  [Exclude<Names<(typeof en)[`${K}.other` & MessageKey]>, 'n'>] extends [never] ? []
    : [values: Record<Exclude<Names<(typeof en)[`${K}.other` & MessageKey]>, 'n'>, Value>];

/** Accented, bracketed, longer English, to find text that isn't translated and
 *  layouts that don't stretch. Not offered in Settings: see CONTRIBUTING. */
export const PSEUDO = 'en-XA';

/** Kept so the login page, which can't read the settings, has the language. */
const STORE_KEY = 'yata-language';

let language = 'en';
let pluralRules = new Intl.PluralRules('en');

/** The language Yata has for a wanted tag: itself, else its base language. */
export function match(wanted: string, available = Object.keys(LOCALES)): string | undefined {
  const find = (tag: string) => available.find(a => a.toLowerCase() === tag);
  let tag = wanted.toLowerCase();
  while (tag) {
    const hit = find(tag);
    if (hit) return hit;
    tag = tag.slice(0, Math.max(0, tag.lastIndexOf('-')));
  }
  // pt finds pt-BR when that is the only one there is.
  return available.find(a => a.toLowerCase().startsWith(`${wanted.toLowerCase()}-`));
}

/** Settles the language: the setting, or with none the browser's. */
export function setLanguage(setting: string): void {
  if (setting) localStore.set(STORE_KEY, setting); else localStore.remove(STORE_KEY);
  const wanted = setting ? [setting] : navigator.languages ?? [navigator.language];
  const next = setting === PSEUDO ? PSEUDO : wanted.map(w => match(w)).find(Boolean) ?? 'en';
  // Translating again would undo texts the page has changed since.
  if (next === language) return;
  language = next;
  pluralRules = new Intl.PluralRules(language === PSEUDO ? 'en' : language);
  document.documentElement.lang = language;
  translatePage();
}

/** Before the settings are known: the last language used here. */
export function initLanguage(): void {
  setLanguage(localStore.get(STORE_KEY) ?? '');
}

/** What Intl formats dates and numbers with. The browser's own region where it
 *  is the same language, so British English keeps its day before its month. */
export function intlLocale(): string {
  const base = (tag: string) => tag.toLowerCase().split('-')[0];
  if (language === PSEUDO) return 'en';
  return (navigator.languages ?? []).find(l => base(l) === base(language)) ?? language;
}

/** A message without values, for a key that comes from a table. */
export function message(key: string): string {
  if (language === PSEUDO) return pseudo((en as Record<string, string>)[key] ?? key);
  return (LOCALES[language]?.messages as Record<string, string>)[key] ?? (en as Record<string, string>)[key] ?? key;
}

const fill = (text: string, values: Record<string, Value> = {}): string =>
  text.replace(/\{(\w+)\}/g, (whole, name) => (name in values ? String(values[name]) : whole));

export function tr<K extends MessageKey>(key: K, ...[values]: Args<(typeof en)[K]>): string {
  return fill(message(key), values);
}

export function tn<K extends PluralKey>(key: K, n: number, ...[values]: PluralArgs<K>): string {
  return fill(plural(key, n), { ...values, n: count(n) });
}

const count = (n: number): string => n.toLocaleString(intlLocale());

function plural(key: string, n: number): string {
  const has = (k: string) => k in en || k in (LOCALES[language]?.messages ?? {});
  const form = `${key}.${pluralRules.select(n)}`;
  return message(has(form) ? form : `${key}.other`);
}

/** Markup made elsewhere, such as a link, to go into a message as it is. */
class Html {
  readonly html: string;
  constructor(html: string) { this.html = html; }
}
export const html = (safe: string): Html => new Html(safe);

type HtmlValues<A extends unknown[]> = { [I in keyof A]: { [N in keyof A[I]]: Value | Html } };
const escaped = (values: Record<string, Value | Html> = {}): Record<string, string> =>
  Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v instanceof Html ? v.html : esc(v)]));

export function th<K extends MessageKey>(key: K, ...[values]: HtmlValues<Args<(typeof en)[K]>>): string {
  return fill(markup(message(key)), escaped(values as Record<string, Value | Html> | undefined));
}

/** tn() as markup, like th(). */
export function thn<K extends PluralKey>(key: K, n: number, ...[values]: HtmlValues<PluralArgs<K>>): string {
  return fill(markup(plural(key, n)), { ...escaped(values as Record<string, Value | Html> | undefined), n: count(n) });
}

/** "a, b and c", or "a, b or c". */
export function listOf(items: string[], type: 'and' | 'or' = 'and'): string {
  const locale = language === PSEUDO || language === 'en' ? 'en-GB' : language; // no comma before "and"
  return new Intl.ListFormat(locale, { type: type === 'or' ? 'disjunction' : 'conjunction' }).format(items);
}

const markup = (text: string): string =>
  esc(text).replace(/&lt;(\/?(?:b|strong|em|code)|br)&gt;/g, '<$1>');

const ACCENTS: Record<string, string> = {
  a: 'á', c: 'ç', e: 'é', g: 'ğ', i: 'í', l: 'ł', n: 'ñ', o: 'ö', r: 'ř', s: 'š', u: 'ü', y: 'ý', z: 'ž',
  A: 'Å', C: 'Ç', E: 'É', I: 'Î', N: 'Ñ', O: 'Ø', S: 'Š', U: 'Û',
};

/** English with accents and about 40% more length, leaving {names} and tags. */
export function pseudo(text: string): string {
  const accented = text.split(/(\{\w+\}|<[^>]*>)/).map((part, i) =>
    i % 2 ? part : part.replace(/[a-zA-Z]/g, ch => ACCENTS[ch] ?? ch)).join('');
  const letters = text.replace(/\{\w+\}|<[^>]*>/g, '').length;
  const words: string[] = [];
  for (let need = Math.ceil(letters * 0.4); need > 0; need -= 6) words.push('łörém'.slice(0, Math.max(1, need)));
  return `[${accented} ${words.join(' ')}]`;
}

// ── The page's own markup (templates/index.html) ───────────────────────────
// It carries its English text, so it reads right before any script runs, and
// names the message beside it: data-i18n for the text, data-i18n-<attribute>
// for an attribute. A test keeps the two the same.

export const I18N_ATTRIBUTES = ['title', 'placeholder', 'aria-label', 'data-help'] as const;

export function translatePage(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach(el => {
    el.innerHTML = markup(message(el.dataset['i18n'] ?? ''));
  });
  for (const attr of I18N_ATTRIBUTES) {
    root.querySelectorAll<HTMLElement>(`[data-i18n-${attr}]`).forEach(el => {
      el.setAttribute(attr, message(el.getAttribute(`data-i18n-${attr}`) ?? ''));
    });
  }
}

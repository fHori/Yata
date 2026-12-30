// Run with `npm test` in web/.
// The texts (src/i18n): choosing a language, filling messages in, and that the
// page's markup, the sources and every translation agree with en.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { openPage } from './page.ts';
import { sources } from './markup.ts';

const { document } = openPage();
const i18n = await import('../src/i18n/i18n.ts');
const { en } = await import('../src/i18n/en.ts');
const { NOTES } = await import('../src/views/pathways.ts');
const { LOCALES } = await import('../src/i18n/locales.ts');
const { tr, th, tn, match, pseudo, PSEUDO, setLanguage, I18N_ATTRIBUTES } = i18n;

const english = en as Record<string, string>;
const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
const tagsIn = (s: string) => (s.match(/<[^>]*>/g) ?? []).sort();

// Messages these tests need whatever en.ts holds.
Object.assign(LOCALES, { 'xx-YY': { name: 'Test', messages: {} } });
const own = LOCALES['xx-YY'].messages as Record<string, string>;

test('a language is found by its tag, its base or its only region', () => {
  const have = ['en', 'pt-BR', 'de'];
  assert.equal(match('de', have), 'de');
  assert.equal(match('de-AT', have), 'de');
  assert.equal(match('PT-br', have), 'pt-BR');
  assert.equal(match('pt', have), 'pt-BR');
  assert.equal(match('fr', have), undefined);
  assert.equal(match('', have), undefined);
});

test('the setting is used, English fills the gaps, and <html lang> follows', () => {
  own['settings.language'] = 'Lang {x}';
  setLanguage('xx-YY');
  assert.equal(document.documentElement.lang, 'xx-YY');
  assert.equal(tr('settings.language'), 'Lang {x}');
  assert.equal(tr('table.show_details', { name: 'x' }), 'Show details for x');
  setLanguage('zz');
  assert.equal(document.documentElement.lang, 'en');
});

test('th escapes the message and its values, and keeps only bare tags', () => {
  own['table.show_details'] = '<b>{name}</b> <img src=x onerror=1> <b class="x">';
  setLanguage('xx-YY');
  assert.equal(th('table.show_details', { name: '<i>&' }),
    '<b>&lt;i&gt;&amp;</b> &lt;img src=x onerror=1&gt; &lt;b class=&quot;x&quot;&gt;');
  assert.equal(tr('table.show_details', { name: '$& {name}' }).includes('$& {name}'), true, 'a value is not filled in again');
  delete own['table.show_details'];
  setLanguage('en');
});

test('a count picks the plural form the language has', () => {
  Object.assign(english, { 'test.one': '{n} thing', 'test.other': '{n} things' });
  const count = tn as unknown as (key: string, n: number) => string;
  assert.deepEqual([0, 1, 2].map(n => count('test', n)), ['0 things', '1 thing', '2 things']);
  delete english['test.one']; delete english['test.other'];
});

test('the test language stretches the text and keeps names and tags', () => {
  const s = pseudo('Delete <b>{name}</b> now');
  assert.match(s, /^\[.*<b>\{name\}<\/b>.*\]$/);
  assert.ok(s.length > 'Delete <b>{name}</b> now'.length * 1.2);
});

test('the page shows the English messages it names', () => {
  setLanguage('en');
  const wrong: string[] = [];
  const same = (key: string, shown: string) => {
    const text = shown.replace(/\s+/g, ' ').trim();
    if (english[key] !== text) wrong.push(`${key}: page has “${text}”, en.ts “${english[key]}”`);
  };
  for (const el of document.querySelectorAll('[data-i18n]')) same(el.getAttribute('data-i18n')!, el.innerHTML.replace(/&amp;/g, '&'));
  for (const a of I18N_ATTRIBUTES)
    for (const el of document.querySelectorAll(`[data-i18n-${a}]`)) same(el.getAttribute(`data-i18n-${a}`)!, el.getAttribute(a) ?? '');
  assert.deepEqual(wrong, []);
});

test('switching the language rewrites the page', () => {
  setLanguage(PSEUDO);
  for (const el of document.querySelectorAll('[data-i18n]')) assert.match(el.textContent!, /^\[.*\]$/s);
  setLanguage('en');
});

test('every message is used, and every note of the server has one', () => {
  const code = sources.filter(s => !/i18n\/\w+\.ts$/.test(s.file)).map(s => s.text).join('\n');
  const unused = Object.keys(english).map(k => k.replace(/\.(one|other)$/, '')).filter(k => !code.includes(`'${k}'`) && !code.includes(`"${k}"`));
  assert.deepEqual([...new Set(unused)], []);
  const engine = readFileSync(new URL('../../internal/pathways/engine.go', import.meta.url), 'utf8');
  const table = /var notes = map\[string\]string\{\n([\s\S]*?)\n\}/.exec(engine)![1];
  const codes = [...table.matchAll(/^\t"(\w+)":/gm)].map(m => m[1]);
  assert.deepEqual(codes.sort(), Object.keys(NOTES).sort());
});

/** Text a reader sees that no message holds: between tags and in titles. */
test('no visible text is written outside the messages', () => {
  const allowed = /^(&times;|Yata|qui|Prowlarr|Jackett|TEST|TiB|GiB|Discord|Telegram|Gotify)$/;
  const words = (s: string) => /[A-Za-z]{2}/.test(s) && !allowed.test(s.trim());
  const found: string[] = [];
  for (const { file, text } of sources.filter(s => s.file.endsWith('.ts') && !s.file.includes('/i18n/'))) {
    const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if (ts.isTemplateExpression(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        const raw = ts.isTemplateExpression(node)
          ? node.head.text + node.templateSpans.map(s => `\u0001${s.literal.text}`).join('') : node.text;
        if (/<\/?[a-z]/.test(raw)) {
          const seen = [...raw.matchAll(/ (?:title|placeholder|aria-label|data-help)="([^"]*)"/g)].map(m => m[1]);
          const shown = raw.replace(/<(svg|pre)\b[\s\S]*?<\/\1>/g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/^[^<>]*>/, '');
          seen.push(...shown.split(/<[^>]*>?/));
          for (const s of seen) if (words(s)) found.push(`${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${s.trim().slice(0, 80)}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(tree);
  }
  assert.deepEqual(found, []);
});

test('no message is read while a module loads, before the language is known', () => {
  const early: string[] = [];
  for (const { file, text } of sources.filter(s => s.file.endsWith('.ts'))) {
    const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionLike(node)) return;
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && ['tr', 'tn', 'th', 'thn'].includes(node.expression.text))
        early.push(`${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
      ts.forEachChild(node, visit);
    };
    visit(tree);
  }
  assert.deepEqual(early, []);
});

for (const [tag, { messages }] of Object.entries(LOCALES).filter(([tag]) => tag !== 'en' && tag !== 'xx-YY')) {
  test(`${tag} keeps names and tags`, t => {
    const has = messages as Record<string, string>;
    // Shown in English until translated, so a new text needn't wait for every language.
    const missing = Object.keys(english).filter(k => !(k in has));
    if (missing.length) t.diagnostic(`${tag} lacks ${missing.length}: ${missing.join(', ')}`);
    for (const [key, text] of Object.entries(has)) {
      // A plural form English lacks is checked against .other.
      const source = english[key] ?? english[key.replace(/\.\w+$/, '.other')];
      assert.ok(source, `${key} is not in en.ts`);
      if (!/\.(zero|one|two)$/.test(key)) assert.deepEqual(names(text), names(source), key);
      assert.deepEqual(tagsIn(text), tagsIn(source), key);
    }
  });
}

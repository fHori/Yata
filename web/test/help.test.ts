// Run with `npm test` in web/.
// The help icons (components/help.ts): how the popover opens and closes, and
// that every icon in the page has a name and a text. Its position needs
// layout, so that is checked in a browser.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openPage, until } from './page.ts';

const { document } = openPage();
const { initHelp } = await import('../src/components/help.ts');
initHelp();

const icons = [...document.querySelectorAll<HTMLElement>('.set-info')];
const [first, second] = icons;
const popover = () => document.getElementById('help-popover');
const isOpen = () => !!popover() && !popover()!.hidden;
const fire = (el: Element | Document, type: string, init: Record<string, unknown> = {}) =>
  el.dispatchEvent(new (window as any).PointerEvent(type, { bubbles: true, pointerType: 'mouse', ...init }));
const press = (key: string) =>
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

beforeEach(() => { (document.activeElement as HTMLElement | null)?.blur?.(); fire(document.body, 'pointerdown'); });

test('every help icon is a button with a name and a text', () => {
  assert.ok(icons.length > 20);
  for (const icon of icons) {
    assert.equal(icon.tagName, 'BUTTON');
    assert.equal(icon.getAttribute('type'), 'button');
    assert.match(icon.getAttribute('aria-label') ?? '', /^About \S/);
    assert.ok(icon.getAttribute('data-help'));
    assert.equal(icon.hasAttribute('title'), false);
  }
});

test('no label hands its click to the help icon inside it', () => {
  for (const icon of icons) {
    const label = icon.closest('label');
    if (!label || label.htmlFor) continue;
    assert.notEqual(label.querySelector('button, input, select, textarea'), icon, icon.getAttribute('aria-label')!);
  }
});

test('hover opens it, and leaving closes it after a moment', async () => {
  fire(first, 'pointerover');
  assert.ok(isOpen());
  assert.equal(popover()!.textContent, first.getAttribute('data-help'));
  assert.equal(first.getAttribute('aria-describedby'), 'help-popover');
  fire(first, 'pointerout');
  assert.ok(isOpen());
  await until(() => !isOpen(), 'the popover to close');
  assert.equal(first.hasAttribute('aria-describedby'), false);
});

test('the pointer can move into the popover', async () => {
  fire(first, 'pointerover');
  fire(first, 'pointerout');
  fire(popover()!, 'pointerover');
  await new Promise(r => setTimeout(r, 250));
  assert.ok(isOpen());
});

test('a finger opens it by tapping, not by touching', () => {
  fire(first, 'pointerover', { pointerType: 'touch' });
  assert.equal(isOpen(), false);
  first.click();
  assert.ok(isOpen());
});

test('focus opens it and moving on closes it', async () => {
  first.focus();
  await until(isOpen, 'the popover to open');
  second.focus();
  await until(() => popover()!.textContent === second.getAttribute('data-help') && isOpen(), 'the second text');
  assert.equal(first.hasAttribute('aria-describedby'), false);
});

test('Escape closes only the popover, then reaches the page again', () => {
  let heard = 0;
  const count = () => { heard++; };
  document.addEventListener('keydown', count);
  first.click();
  press('Escape');
  assert.equal(isOpen(), false);
  assert.equal(heard, 0);
  press('Escape');
  assert.equal(heard, 1);
  document.removeEventListener('keydown', count);
});

test('pressing elsewhere closes it', () => {
  first.click();
  fire(document.body, 'pointerdown');
  assert.equal(isOpen(), false);
});

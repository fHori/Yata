// components/help.ts — the help icon beside a label. Markup is a
// <button class="set-info" aria-label="About …" data-help="…"> and nothing
// else: one set of listeners serves every icon, including ones drawn later,
// and one popover is reused for all of them.
//
// It is a button rather than a title so it works by touch and by keyboard.

const GAP = 8;          // between the icon and the popover
const EDGE = 12;        // kept clear at the sides of the window
const CLOSE_DELAY = 150; // long enough to move the pointer into the popover

let popover: HTMLElement | null = null;
let current: HTMLElement | null = null;
let openedAt = { left: 0, top: 0 };
let closeTimer: ReturnType<typeof setTimeout> | undefined;

const iconAt = (target: EventTarget | null): HTMLElement | null =>
  (target as Element | null)?.closest?.<HTMLElement>('[data-help]') ?? null;

const inPopover = (target: EventTarget | null): boolean =>
  !!popover && popover.contains(target as Node | null);

function ensurePopover(): HTMLElement {
  if (!popover) {
    popover = document.createElement('div');
    popover.id = 'help-popover';
    popover.className = 'help-popover';
    popover.setAttribute('role', 'tooltip');
    popover.hidden = true;
    document.body.appendChild(popover);
  }
  return popover;
}

function open(icon: HTMLElement): void {
  clearTimeout(closeTimer);
  if (current === icon) return;
  close();
  const box = ensurePopover();
  box.textContent = icon.getAttribute('data-help');
  box.hidden = false;
  icon.setAttribute('aria-describedby', box.id);
  current = icon;

  const at = icon.getBoundingClientRect();
  const size = box.getBoundingClientRect();
  openedAt = { left: at.left, top: at.top };
  const left = Math.max(EDGE, Math.min(at.left, window.innerWidth - size.width - EDGE));
  const fitsBelow = at.bottom + GAP + size.height <= window.innerHeight - EDGE;
  const top = fitsBelow ? at.bottom + GAP : Math.max(EDGE, at.top - GAP - size.height);
  box.style.left = `${left}px`;
  box.style.top = `${top}px`;
}

function close(): void {
  clearTimeout(closeTimer);
  current?.removeAttribute('aria-describedby');
  current = null;
  if (popover) popover.hidden = true;
}

function closeSoon(): void {
  clearTimeout(closeTimer);
  closeTimer = setTimeout(() => {
    if (document.activeElement !== current) close();
  }, CLOSE_DELAY);
}

/** Starts the help icons. Called once, at boot. */
export function initHelp(): void {
  // Touch opens by click: a finger has no hover, and leaves as it lifts.
  document.addEventListener('pointerover', e => {
    if (e.pointerType === 'touch') return;
    const icon = iconAt(e.target);
    if (icon) open(icon);
    else if (inPopover(e.target)) clearTimeout(closeTimer);
  });
  document.addEventListener('pointerout', e => {
    if (e.pointerType === 'touch' || !current) return;
    if (iconAt(e.target) === current || inPopover(e.target)) closeSoon();
  });

  // A frame late: moving focus to an icon off screen scrolls the page to it,
  // and that scroll would close the popover again.
  document.addEventListener('focusin', e => {
    const icon = iconAt(e.target);
    if (icon) requestAnimationFrame(() => { if (document.activeElement === icon) open(icon); });
  });
  document.addEventListener('focusout', e => {
    // Selecting the popover's text takes the focus away from the icon.
    if (iconAt(e.target) === current && !popover?.matches(':hover')) close();
  });

  document.addEventListener('click', e => {
    const icon = iconAt(e.target);
    if (icon) open(icon);
  });
  document.addEventListener('pointerdown', e => {
    if (current && iconAt(e.target) !== current && !inPopover(e.target)) close();
  });

  // On window, before the listeners that close a dialog: Escape closes the
  // popover first and the dialog behind it next time.
  window.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !current) return;
    e.stopPropagation();
    close();
  }, true);
  window.addEventListener('resize', close);
  // Any scroll that moved the icon. The log view scrolls by itself, and that
  // leaves the icon above it where it was.
  window.addEventListener('scroll', () => {
    if (!current) return;
    const at = current.getBoundingClientRect();
    if (at.left !== openedAt.left || at.top !== openedAt.top) close();
  }, true);
}

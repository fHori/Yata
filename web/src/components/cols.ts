// components/cols.ts — column visibility & order customizer
import type { ColPref } from '../types';
import { COL_DEFS, saveColPrefs } from '../state';
import { esc } from '../utils/format';
import { focusByKey, setSwitch } from '../utils/controls';
import { modalFocusFor } from '../utils/dialog';

let dragSrcKey: string | null = null;

/** Open the column customizer modal and populate the drag-sortable list */
export function openColCustomizer(colPrefs: ColPref[]): void {
  const list = document.getElementById('col-customize-list');
  if (!list) return;

  list.innerHTML = '';

  colPrefs.forEach((pref, i) => {
    const def = COL_DEFS.find(d => d.key === pref.key);
    if (!def) return;

    const item = document.createElement('div');
    item.className = 'col-item';
    item.dataset['key'] = pref.key;
    item.draggable = true;
    item.innerHTML = `
      <span class="col-item-drag">
        <svg width="12" height="16" viewBox="0 0 12 16" fill="currentColor" style="opacity:.4">
          <circle cx="4" cy="3" r="1.5"/><circle cx="8" cy="3" r="1.5"/>
          <circle cx="4" cy="8" r="1.5"/><circle cx="8" cy="8" r="1.5"/>
          <circle cx="4" cy="13" r="1.5"/><circle cx="8" cy="13" r="1.5"/>
        </svg>
      </span>
      <span class="col-item-label">${esc(def.label)}</span>
      ${([[-1, 'up', '18 15 12 9 6 15'], [1, 'down', '6 9 12 15 18 9']] as const).map(([by, way, points]) =>
        `<button type="button" class="col-item-move" data-by="${by}" data-focus-key="col-${way}:${esc(pref.key)}" aria-label="Move ${esc(def.label)} ${way}"${colPrefs[i + by] ? '' : ' disabled'}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="${points}"/></svg></button>`).join('')}
      <button type="button" class="col-item-toggle ${pref.visible ? 'on' : ''}" data-key="${pref.key}"
        role="switch" aria-checked="${pref.visible}" aria-label="Show the ${esc(def.label)} column"
        data-click="toggleColVisible" data-id="${esc(pref.key)}"
        ${def.always ? 'disabled' : ''}></button>`;

    // The same as a drag, for a keyboard or an unsteady hand.
    item.querySelectorAll<HTMLElement>('.col-item-move').forEach(b => {
      b.onclick = () => {
        const by = Number(b.dataset['by']);
        const [moved] = colPrefs.splice(i, 1);
        colPrefs.splice(i + by, 0, moved);
        saveColPrefs(colPrefs);
        openColCustomizer(colPrefs);
        // At the end of the list its button is off: the other one is next to it.
        focusByKey(by < 0 ? [`col-up:${pref.key}`, `col-down:${pref.key}`] : [`col-down:${pref.key}`, `col-up:${pref.key}`]);
      };
    });

    // Drag-and-drop reorder
    item.addEventListener('dragstart', e => {
      dragSrcKey = pref.key;
      item.classList.add('dragging-col');
      e.dataTransfer!.effectAllowed = 'move';
    });
    item.addEventListener('dragend', () => {
      item.classList.remove('dragging-col');
      list.querySelectorAll('.col-item').forEach(i => i.classList.remove('drag-over-col'));
    });
    item.addEventListener('dragover', e => {
      e.preventDefault();
      if (pref.key !== dragSrcKey) {
        list.querySelectorAll('.col-item').forEach(i => i.classList.remove('drag-over-col'));
        item.classList.add('drag-over-col');
      }
    });
    item.addEventListener('dragleave', () => item.classList.remove('drag-over-col'));
    item.addEventListener('drop', e => {
      e.preventDefault();
      item.classList.remove('drag-over-col');
      if (!dragSrcKey || dragSrcKey === pref.key) return;
      const fi = colPrefs.findIndex(c => c.key === dragSrcKey);
      const ti = colPrefs.findIndex(c => c.key === pref.key);
      if (fi < 0 || ti < 0) return;
      const [moved] = colPrefs.splice(fi, 1);
      colPrefs.splice(ti, 0, moved);
      saveColPrefs(colPrefs);
      openColCustomizer(colPrefs);
    });

    list.appendChild(item);
  });

  const modal = document.getElementById('col-modal');
  modal?.classList.add('open');
  modalFocusFor(modal)?.open(); // a no-op when a drag re-renders it open
}

/** Toggle a column's visibility in-place */
export function toggleColVisible(key: string, el: Element, colPrefs: ColPref[]): void {
  const pref = colPrefs.find(c => c.key === key);
  if (!pref) return;
  pref.visible = !pref.visible;
  setSwitch(el, pref.visible);
  saveColPrefs(colPrefs);
}

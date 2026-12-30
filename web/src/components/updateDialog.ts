// components/updateDialog.ts — what a newer version brings, and how to update
// this install; and what newer definitions change, with the button that uses
// them. Opened from Settings → General → About and from the update alerts. It
// contacts GitHub only when its own Check button is clicked.
import { tr, th, html } from '../i18n/i18n';
import * as api from '../api';
import type { UpdateStatus } from '../types';
import { esc, safeUrl } from '../utils/format';
import { registerActions } from '../utils/actions';
import { modalFocusFor } from '../utils/dialog';
import { REPO_FILE, renderNotes } from '../utils/releaseNotes';
import { toast } from './toast';

const RELEASES = 'https://github.com/Yata-Dash/Yata-Dash/releases';

const link = (href: string, text: string) =>
  `<a class="link-accent" href="${esc(safeUrl(href))}" target="_blank" rel="noopener noreferrer">${text}</a>`;

/** The steps for the way this Yata was installed. */
export function updateSteps(s: UpdateStatus): string {
  const latest = esc(s.app.latest ?? '');
  const { kind, os, download } = s.install;
  if (kind === 'docker') {
    return `<ol>
      <li>${th('updateDialog.if_the_image_line_in', { latest })}</li>
      <li>${th('updateDialog.in_that_files_folder_run')}<pre>docker compose pull\ndocker compose up -d</pre></li>
    </ol>
    <p>${th('updateDialog.with_unraid_portainer_or_another')}</p>`;
  }
  if (kind === 'source') {
    return `<ol>
      <li>${th('updateDialog.stop_yata')}</li>
      <li>${th('updateDialog.in_its_folder_run')}<pre>git pull\n${os === 'windows' ? '.\\build.ps1' : 'make build'}</pre></li>
      <li>${th('updateDialog.start_yata_again')}</li>
    </ol>`;
  }
  const step = download ? th('updateDialog.download', { file: html(link(download, esc(download.split('/').pop()))) })
    : th('updateDialog.download_from', { page: html(link(RELEASES, th('updateDialog.releases_page'))) });
  return `<ol>
    <li>${step}</li>
    <li>${th('updateDialog.stop_yata')}</li>
    <li>${th('updateDialog.in_your_yata_folder_delete')}</li>
    <li>${th('updateDialog.copy_everything_from_the_unzipped')}</li>
    <li>${th('updateDialog.start_yata_again')}</li>
  </ol>`;
}

function whatsNew(s: UpdateStatus): string {
  if (!s.releases?.length) {
    return `<p>${th('updateDialog.no_notes', { page: html(link(RELEASES, th('updateDialog.releases_page'))) })}</p>`;
  }
  // The newest is open; the ones in between are a click away.
  return s.releases.map((r, i) =>
    `<details class="update-release"${i ? '' : ' open'}><summary>${esc(r.version)}</summary>${renderNotes(r.notes)}</details>`).join('');
}

/** What newer definitions change here, and the button. */
function definitionChanges({ changes: c, published, moved_keys }: NonNullable<UpdateStatus['definitions']>): string {
  const item = (label: string, names: string[] = []) => names.length ? `<li>${th('updateDialog.text', { label, names: names.join(', ') })}</li>` : '';
  const trackers = (change: string) => (c.trackers ?? []).filter(t => t.change === change).map(t => t.name);
  const moved = (moved_keys ?? [])
    .map(k => `<p class="update-warn">${th('updateDialog.after_this_update_your_key', { tracker: k.tracker, address: k.address })}</p>`).join('');
  const kept = c.kept?.length ? `<p>${th('updateDialog.you_have_your_own_version', { kept: c.kept.join(', ') })}</p>` : '';
  const held = c.held?.length ? `<p>${th('updateDialog.these_need_a_newer_yata', { held: c.held.join(', ') })}</p>` : '';
  const needed = c.needed?.length ? `<p>${th('updateDialog.one_of_your_own_definitions', { needed: c.needed.join(', ') })}</p>` : '';
  return `<ul>
    ${item(tr('updateDialog.new'), trackers('added'))}
    ${item(tr('updateDialog.changed'), trackers('changed'))}
    ${item(tr('updateDialog.removed'), trackers('removed'))}
    ${item(tr('updateDialog.asked_not_to_be_supported'), c.opt_outs)}
    ${item(tr('updateDialog.supported_again'), c.opted_in)}
    ${item(tr('updateDialog.platforms_changed'), c.types)}
    ${c.pathways ? `<li>${th('updateDialog.newer_invite_pathways')}</li>` : ''}
  </ul>
  ${moved}${kept}${held}${needed}
  <div><button type="button" class="btn btn-primary btn-sm" data-click="updateDefinitions" data-published="${published}">${th('updateDialog.update_definitions')}</button></div>`;
}

function render(s: UpdateStatus | null): void {
  const title = document.getElementById('update-modal-title');
  const body = document.getElementById('update-modal-body');
  if (!title || !body) return;
  const newer = s?.definitions?.update_available ? definitionChanges(s.definitions) : '';
  if (s?.app.update_available) {
    title.textContent = tr('updateDialog.yata_is_available', { latest: s.app.latest ?? '' });
    body.innerHTML = `
      <p>${th('updateDialog.you_have', { current: s.app.current })}</p>
      <h3>${th('updateDialog.how_to_update')}</h3>
      ${updateSteps(s)}
      <p>${th('updateDialog.backup', { folder: `backups/before-${s.app.latest}`, link: html(link(REPO_FILE + 'docs/SETUP.md#going-back', th('updateDialog.going_back'))) })}</p>
      ${newer && `<h3>${th('updateDialog.tracker_definitions')}</h3><p>${th('updateDialog.available_now_without_updating_yata')}</p>${newer}`}
      <h3>${th('updateDialog.whats_new')}</h3>
      ${whatsNew(s)}`;
    return;
  }
  if (newer) {
    title.textContent = tr('updateDialog.new_tracker_definitions');
    body.innerHTML = `<p>${th('updateDialog.used_at_once_no_restart')}</p>${newer}`;
    return;
  }
  // From an alert: raised before Yata was updated, or before it restarted,
  // which forgets what the last check found.
  title.textContent = tr('updateDialog.yata_updates');
  const said = !s ? tr('updateDialog.yata_didnt_answer')
    : s.error ? tr('updateDialog.the_last_check_failed', { error: s.error })
    : s.checked_at ? tr('updateDialog.you_have_the_newest_version', { current: s.app.current })
    : tr('updateDialog.you_have_yata_hasnt_checked', { current: s.app.current });
  body.innerHTML = `<p>${said}</p>
    <div><button type="button" class="btn btn-ghost btn-sm" data-click="checkInUpdateDialog">${th('common.check_for_updates')}</button></div>`;
}

export async function openUpdateDialog(): Promise<void> {
  const { ok, data } = await api.fetchUpdateStatus();
  render(ok ? data : null);
  const modal = document.getElementById('update-modal');
  modal?.classList.add('open');
  modalFocusFor(modal)?.open();
}

async function checkInUpdateDialog(btn: HTMLButtonElement): Promise<void> {
  btn.disabled = true;
  btn.textContent = tr('common.checking');
  const { ok, data } = await api.runUpdateCheck();
  render(ok ? data : null);
  // The button that had focus is gone.
  document.querySelector<HTMLElement>('#update-modal .modal')?.focus();
}

// What to do on the page once other definitions are in use (see main.ts).
let onDefinitions: (s: UpdateStatus) => void = () => {};
export function whenDefinitionsUpdate(fn: (s: UpdateStatus) => void): void { onDefinitions = fn; }

async function updateDefinitions(btn: HTMLButtonElement): Promise<void> {
  btn.disabled = true;
  btn.textContent = tr('updateDialog.updating');
  const { ok, data } = await api.updateDefinitions(Number(btn.dataset['published']));
  if (!ok) {
    btn.disabled = false;
    btn.textContent = tr('updateDialog.update_definitions');
    const why = (data as unknown as { error?: string })?.error;
    if (why === 'changed_since') {
      const now = await api.fetchUpdateStatus();
      render(now.ok ? now.data : null);
      document.querySelector<HTMLElement>('#update-modal .modal')?.focus(); // the button is gone
      toast(tr('updateDialog.newer_definitions_were_found_since'), 'warning');
      return;
    }
    toast(why === 'check_first' ? tr('updateDialog.check_for_updates_again_first') : why ? tr('updateDialog.not_updated_why', { why }) : tr('updateDialog.not_updated'), 'error');
    return;
  }
  toast(tr('updateDialog.definitions_updated'), 'success');
  onDefinitions(data);
  if (data.app.update_available) render(data); // the rest is still news
  else closeUpdateDialog();
}

/** False when it wasn't open. */
export function closeUpdateDialog(): boolean {
  const modal = document.getElementById('update-modal');
  if (!modal?.classList.contains('open')) return false;
  modalFocusFor(modal)?.close();
  modal.classList.remove('open');
  return true;
}

registerActions('click', {
  openUpdateDialog: () => { void openUpdateDialog(); },
  checkInUpdateDialog: el => { void checkInUpdateDialog(el as HTMLButtonElement); },
  updateDefinitions: el => { void updateDefinitions(el as HTMLButtonElement); },
  closeUpdateDialog: () => { closeUpdateDialog(); },
});

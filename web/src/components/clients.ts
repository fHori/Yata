// components/clients.ts — the torrent clients Yata reads (Settings →
// Integrations): a card for each, to switch on and off, edit and delete, and
// one to connect another. Unlike the settings around it, a card is saved by
// what is done on it, and a login only by Connect: a few wrong ones make
// qBittorrent block Yata's address.
import { tr, th, html } from '../i18n/i18n';
import type { ClientKind, QUIInstance, TorrentClient } from '../types';
import * as api from '../api';
import { appSettings, quiInstances, setTorrentClients } from '../state';
import { registerActions } from '../utils/actions';
import { keepFocus, setSwitch } from '../utils/controls';
import { esc } from '../utils/format';
import { barProblem, isRead, sourceName } from './qui';
import type { ToastType } from './toast';

/** What the kinds differ in on the page. */
interface Kind {
  id: ClientKind;
  name: string;
  about: string;
  address: { label: string; placeholder: string; hint: string };
  username: boolean;
  password: { label: string; hint?: string };
  /** What went wrong and what to do about it, by the server's code. */
  problems: Record<string, string>;
}
const KINDS: Kind[] = [{
  id: 'qui', name: 'qui',
  get about() {
    return th('clients.about_qui', { qui: html('<a class="link-accent" href="https://github.com/autobrr/qui" target="_blank" rel="noopener noreferrer">qui</a>') });
  },
  address: { get label() { return tr('clients.address'); }, placeholder: 'http://localhost:7476', get hint() { return tr('clients.the_address_you_open_qui'); } },
  username: false,
  password: { get label() { return tr('clients.api_key'); }, get hint() { return tr('clients.qui_and_rarr_settings_and'); } },
  problems: {
    get connection_error() { return tr('clients.nothing_answers_at_that_address'); },
    get login_needed() { return tr('clients.qui_wants_an_api_key'); },
    get http_401() { return tr('clients.qui_didnt_accept_this_api'); },
    get http_403() { return tr('clients.qui_refused_this_api_key'); },
    get not_qui() { return tr('clients.something_answers_there_but_it'); },
    get no_instances() { return tr('clients.qui_has_no_instance_switched'); },
    get password_needed() { return tr('clients.this_is_a_different_address'); },
  },
}, {
  id: 'qbittorrent', name: 'qBittorrent',
  get about() { return tr('clients.reads_one_qbittorrent_directly_without'); },
  address: { get label() { return tr('clients.web_ui_address'); }, placeholder: 'http://localhost:8080', get hint() { return tr('clients.qbittorrent_and_rarr_options_and'); } },
  username: true,
  password: { get label() { return tr('clients.password_or_api_key'); }, get hint() { return tr('clients.an_api_key_qbittorrent_5'); } },
  problems: {
    get connection_error() { return tr('clients.nothing_answers_at_that_address_2'); },
    get login_refused() { return tr('clients.qbittorrent_didnt_accept_this_username'); },
    get login_blocked() { return tr('clients.qbittorrent_has_blocked_yata_after'); },
    get key_refused() { return tr('clients.qbittorrent_didnt_accept_this_api'); },
    get login_needed() { return tr('clients.qbittorrent_wants_a_username_and'); },
    get not_qbittorrent() { return tr('clients.something_answers_there_but_it_2'); },
    get address_refused() { return tr('clients.address_refused'); },
    get proxy_login() { return tr('clients.proxy_login'); },
  },
}, {
  id: 'deluge', name: 'Deluge',
  get about() { return tr('clients.reads_one_deluge_through_its'); },
  address: { get label() { return tr('clients.web_ui_address'); }, placeholder: 'http://localhost:8112', get hint() { return tr('clients.not_the_daemon_and_rsquo'); } },
  username: false,
  password: { get label() { return tr('clients.web_ui_password'); } },
  problems: {
    get connection_error() { return tr('clients.nothing_answers_at_that_address_3'); },
    get login_refused() { return tr('clients.deluge_didnt_accept_this_password'); },
    get not_deluge() { return tr('clients.something_answers_there_but_it_3'); },
    get daemon_offline() { return tr('clients.deluges_web_ui_answers_but'); },
    get daemon_not_chosen() { return tr('clients.deluges_web_ui_isnt_connected'); },
  },
}];
const kindOf = (id: ClientKind) => KINDS.find(k => k.id === id)!;
const PROBLEMS: Record<string, string> = {
  get redirected() { return tr('clients.that_address_redirects_enter_the'); },
  get bad_certificate() { return tr('clients.yatas_machine_doesnt_trust_its'); },
  get bad_reply() { return tr('clients.its_answer_couldnt_be_read'); },
  get password_needed() { return tr('clients.this_is_a_different_address_2'); },
};
export const connectProblem = (kind: ClientKind, code: string): string =>
  kindOf(kind).problems[code] ?? PROBLEMS[code] ?? (code.startsWith('http_')
    ? tr('clients.something_answers_there_with_http', { code: code.slice(5), name: kindOf(kind).name }) : tr('clients.couldnt_connect', { code }));

export interface ClientsDeps {
  toast: (msg: string, type?: ToastType) => void;
  loadSettings: () => Promise<boolean>;
  /** Redraw the bars, and read them. */
  refreshBars: () => void;
}
let _deps: ClientsDeps;

/** The id of the card a new client is entered on. */
const NEW = '+';
/** The kind it is for; null while there is no such card. */
let adding: ClientKind | null = null;
/** The client whose options are open, and the one whose deletion is asked about. */
let open: string | null = null;
let asking: string | null = null;
/** Clients being connected: a second try while the first is out would count too. */
const connecting = new Set<string>();
/** Counts those, so an answer about an earlier connection can be told. */
const tries = new Map<string, number>();
interface Status { short: string; text: string; colour: 'green' | 'amber' | 'red' | '' }
const NO_STATUS: Status = { short: '', text: '', colour: '' };
const statuses = new Map<string, Status>();

const list = () => document.getElementById('s-clients-list');
const cardOf = (id: string) => list()?.querySelector<HTMLElement>(`[data-client-card="${id}"]`) ?? null;
const clientOf = (id: string) => appSettings.torrent_clients.find(c => c.id === id);
const fieldOf = (id: string, name: string) => document.getElementById(`client-${id}-${name}`) as HTMLInputElement | null;

/** What a client read directly can be the backup for, as config.CanBackUp has
 *  it: one of the same software, where neither is part of such a pair already. */
function backupChoices(c: TorrentClient): string[] {
  const others = appSettings.torrent_clients.filter(o => o.id !== c.id);
  if (c.kind === 'qui' || others.some(o => o.backup_for === c.id)) return [];
  const taken = new Set(others.map(o => o.backup_for));
  return others.filter(o => !o.backup_for && (o.kind === 'deluge') === (c.kind === 'deluge'))
    .flatMap(o => {
      if (o.kind !== 'qui') return [o.id];
      const [id, n] = (c.backup_for ?? '').split('/');
      const its = id === o.id && n && !o.instances.includes(Number(n)) ? [...o.instances, Number(n)] : o.instances;
      return its.map(i => `${o.id}/${i}`);
    })
    .filter(source => !taken.has(source));
}

const nameOf = (source: string) => sourceName(source, appSettings.torrent_clients, quiInstances);

/** The client each turned out to be the same as, where it isn't its backup. */
const same = new Map<string, string>();

/** See whether a client is one that Yata reads already, to offer to make it the
 *  backup. That reads the torrents of both, so only where it may have changed. */
async function lookForSame(id: string): Promise<void> {
  const c = clientOf(id);
  if (!c?.enabled || c.backup_for || !backupChoices(c).length) return;
  const before = tries.get(id);
  const { ok, data } = await api.fetchClientSame(id);
  if (!ok || tries.get(id) !== before) return;
  same.set(id, data?.same_as ?? '');
  const now = clientOf(id);
  if (now) sync(now);
}

/** Changes go out one at a time, so that the list the last one answers with is
 *  the latest there is. */
let last: Promise<unknown> = Promise.resolve();
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const mine = last.then(job);
  last = mine.catch(() => {});
  return mine;
}

// ── How a client is doing ─────────────────────────────────────────────────

function setStatus(id: string, status: Status): void {
  statuses.set(id, status);
  showStatus(id);
}

function showStatus(id: string): void {
  const { short, text, colour } = statuses.get(id) ?? NO_STATUS;
  const put = (part: string, says: string) => {
    const el = cardOf(id)?.querySelector<HTMLElement>(part);
    if (el) { el.textContent = says; el.style.color = colour ? `var(--${colour})` : ''; }
  };
  put('.client-short', short);
  put('.client-status', text);
}

const say = (id: string, text: string, colour: Status['colour']) => setStatus(id, { short: '', text, colour });

/** The last answer about each qui's instances, by when it was asked for. */
const answered = new Map<string, number>();
let asked = 0;

/** Read the instances of a qui, returning what was wrong ('' = nothing). An
 *  answer that a later one has overtaken may be about the qui before this one. */
async function readInstances(id: string): Promise<string> {
  const turn = ++asked;
  const { ok, data } = await api.fetchQUIInstances(id);
  if (!ok || !Array.isArray(data)) return (data as { error?: string } | null)?.error ?? 'connection_error';
  if (turn > (answered.get(id) ?? 0)) {
    answered.set(id, turn);
    quiInstances.set(id, data);
  }
  return '';
}

/** Read the names of every qui's instances, for their bars. */
export async function loadQUIInstances(): Promise<void> {
  await Promise.all(appSettings.torrent_clients.filter(c => c.kind === 'qui' && c.enabled).map(c => readInstances(c.id)));
}

/** Say whether a client can be read. A login that was refused isn't tried
 *  again for this: the server remembers it. */
export async function checkClient(id: string): Promise<void> {
  const c = clientOf(id);
  if (!c) return;
  if (!c.enabled) { showInstances(id, tr('clients.switch_it_on_to_see')); return; }
  const before = tries.get(id);
  let code = '';
  if (c.kind === 'qui') code = await readInstances(id);
  else {
    const { ok, data } = await api.fetchClientStats(id);
    if (!ok) return;
    code = String(data?.['error'] ?? '');
  }
  if (tries.get(id) !== before || connecting.has(id)) return; // Connect has the later word
  showInstances(id, code && unread());
  if (!clientOf(id)?.enabled) return;
  setStatus(id, code ? { short: barProblem(code), text: connectProblem(c.kind, code), colour: 'red' }
    : { short: tr('clients.connected'), text: tr('clients.connected'), colour: 'green' });
}

// ── The cards ─────────────────────────────────────────────────────────────

/** key and next: see keepFocus. */
function button(action: string, id: string, label: string, look: string, key: string, next = ''): string {
  return `<button type="button" class="btn btn-${look} btn-sm" data-click="${action}" data-client="${esc(id)}"
    data-focus-key="${key}-${esc(id)}"${next && ` data-focus-then="${next}-${esc(id)}"`}>${label}</button>`;
}

function actionsHTML(id: string, name: string): string {
  if (id === NEW) return button('cancelNewClient', id, tr('common.cancel'), 'ghost', 'cancel');
  if (asking === id) {
    return `<span class="trk-del-confirm">${th('common.delete', { name })}</span>`
      + button('deleteClient', id, tr('common.delete_2'), 'danger', 'confirm') + button('keepClient', id, tr('common.cancel'), 'ghost', 'keep', 'ask');
  }
  return (open === id ? button('closeClient', id, tr('common.done'), 'primary', 'edit') : button('editClient', id, tr('common.edit'), 'ghost', 'edit'))
    + button('askDeleteClient', id, tr('common.delete_2'), 'danger', 'ask', 'keep');
}

function field(id: string, name: string, label: string, type: string, value: string, more: string, hint = ''): string {
  const at = esc(`client-${id}-${name}`);
  return `<div class="form-group"><label class="form-label" for="${at}">${label}</label>
    <input class="form-input" type="${type}" id="${at}" value="${esc(value)}" data-client="${esc(id)}" ${more}/>
    ${hint && `<span class="form-hint">${hint}</span>`}</div>`;
}

/** Not a login for a password manager to fill in, or offer to save. */
const LOGIN = 'data-lpignore="true" data-1p-ignore data-form-type="other" data-keydown="connectClientOnEnter"';

/** The options of a client, or without one those to connect a new one. */
function bodyHTML(k: Kind, c?: TorrentClient): string {
  const id = c?.id ?? NEW;
  const cols = (left: string, right: string) => `<div class="set-card-cols"><div class="set-stack">${left}</div><div class="set-stack">${right}</div></div>`;
  const address = field(id, 'url', k.address.label, 'url', c?.url ?? '', `placeholder="${k.address.placeholder}" data-keydown="connectClientOnEnter"`, k.address.hint);
  const login = (k.username ? field(id, 'username', 'Username', 'text', c?.username ?? '', `autocomplete="off" ${LOGIN}`) : '')
    + field(id, 'password', k.password.label, 'password', c?.password ?? '', `autocomplete="new-password" ${LOGIN}`, k.password.hint)
    + `<div>${button('connectClient', id, c ? tr('clients.reconnect') : tr('clients.connect'), c ? 'ghost' : 'primary', 'connect')}</div>
    <div class="form-hint client-status" role="status" style="margin-top:8px"></div>`;
  if (!c) {
    const kinds = KINDS.map(x => `<button type="button" class="seg-btn${x === k ? ' active' : ''}" aria-pressed="${x === k}"
      data-click="chooseClientKind" data-kind="${x.id}" data-focus-key="kind-${x.id}">${x.name}</button>`).join('');
    return `<div class="seg" role="group" aria-label="${th('clients.kind_of_torrent_client')}">${kinds}</div>
      <p class="form-hint" style="margin:8px 0 12px">${k.about}</p>${cols(address, login)}`;
  }
  const isQUI = c.kind === 'qui';
  const name = field(id, 'name', 'Name', 'text', c.name, 'maxlength="40" autocomplete="off" data-change="renameClient"',
    isQUI ? tr('clients.used_in_notices_and_on') : tr('clients.shown_on_its_bar_and'));
  const instances = `<div class="set-subhead"><span class="set-subhead-title">${th('clients.instances')}</span>${button('reloadInstances', id, tr('clients.reload'), 'ghost', 'reload')}</div>
    <div class="qui-inst-list"><span class="qui-inst-note">${th('common.loading')}</span></div>`;
  return (isQUI ? cols(name + address + login, instances) : cols(name + address + '<div class="form-group client-role"></div>', login))
    + `<div class="set-card-row"><label class="set-toggle" style="margin-bottom:0"><button type="button" class="toggle-track client-bar" role="switch" aria-checked="false"
      data-click="toggleClientBar" data-client="${esc(id)}"><span class="toggle-thumb"></span></button><span class="set-toggle-label">${isQUI ? th('clients.show_bars') : th('clients.show_bar')}</span></label></div>`;
}

/** What to do with a client's torrents: only where there is a choice. */
function roleHTML(c: TorrentClient): string {
  const choices = backupChoices(c);
  if (!choices.length) return '';
  const at = esc(`client-${c.id}-role`);
  const option = (source: string, label: string) =>
    `<option value="${esc(source)}"${source === (c.backup_for ?? '') ? ' selected' : ''}>${esc(label)}</option>`;
  return `<label class="form-label" for="${at}">${th('clients.its_torrents')}</label>
    <select class="form-input" id="${at}" data-client="${esc(c.id)}" data-change="chooseRole" data-focus-key="role-${esc(c.id)}">
      ${option('', tr('clients.count_with_the_others'))}${choices.map(s => option(s, tr('clients.backup_for', { name: nameOf(s) }))).join('')}</select>
    <span class="form-hint">${th('clients.a_backup_is_read_only')}</span>`;
}

/** What a card says of a client that is a backup, or could be one. */
function pairHTML(c: TorrentClient): string {
  if (c.backup_for) {
    const name = nameOf(c.backup_for);
    return isRead(c.backup_for, appSettings.torrent_clients) ? th('clients.backup_for', { name }) : th('clients.backup_unread', { name });
  }
  const other = same.get(c.id);
  if (!other || !c.enabled || !backupChoices(c).includes(other)) return '';
  return `<span>${th('clients.same_as', { kind: kindOf(c.kind).name, name: nameOf(other) })}</span> `
    + button('makeBackup', c.id, tr('clients.make_it_the_backup'), 'ghost', 'backup', 'edit');
}

function instanceHTML(id: string, i: QUIInstance, read: boolean): string {
  return `<label class="qui-inst-row">
    <input type="checkbox" class="qui-inst-toggle" value="${esc(String(i.id))}" ${read ? 'checked' : ''} data-change="chooseInstances" data-client="${esc(id)}">
    <span class="sdot ${i.connected ? 'green' : 'red'}" style="width:6px;height:6px;flex-shrink:0"></span>
    <span class="qui-inst-label">${esc(i.name || tr('clients.instance', { id: i.id }))}</span>
    <span class="qui-inst-host">${esc(i.isActive === false ? tr('clients.switched_off_in_qui') : i.host || `id:${i.id}`)}</span>
  </label>`;
}

const unread = () => tr('clients.they_cant_be_read_just');

/** Draw a qui's instances where its options are open, or why there are none. */
function showInstances(id: string, note: string): void {
  const box = cardOf(id)?.querySelector('.qui-inst-list');
  const c = clientOf(id);
  if (!box || !c) return;
  box.innerHTML = note ? `<span class="qui-inst-note">${note}</span>`
    : (quiInstances.get(id) ?? []).map(i => instanceHTML(id, i, c.instances.includes(i.id))).join('')
      || `<span class="qui-inst-note">${th('clients.qui_has_no_instances_yet')}</span>`;
}

function drawActions(id: string): void {
  const el = cardOf(id)?.querySelector('.set-card-actions');
  if (el) keepFocus(() => { el.innerHTML = actionsHTML(id, clientOf(id)?.name ?? ''); });
}

/** Draw a card's options, or take them away where they aren't open. */
function drawBody(id: string): void {
  const el = cardOf(id)?.querySelector<HTMLElement>('.set-card-body');
  const c = clientOf(id);
  if (!el) return;
  const html = id === NEW ? bodyHTML(kindOf(adding!)) : c && open === id ? bodyHTML(kindOf(c.kind), c) : '';
  keepFocus(() => { el.innerHTML = html; });
  el.style.display = html ? '' : 'none';
  if (c) sync(c);
  showStatus(id);
}

function addCard(id: string): void {
  const el = document.createElement('div');
  el.className = 'set-card';
  el.dataset['clientCard'] = id;
  el.innerHTML = `<div class="set-card-head">${id === NEW ? `<span class="set-card-name">${th('clients.new_torrent_client')}</span>`
    : `<button type="button" class="toggle-track client-on" role="switch" aria-checked="false" data-click="toggleClient" data-client="${esc(id)}"><span class="toggle-thumb"></span></button>
      <span class="set-card-name"></span>
      <span class="set-card-meta client-kind"></span>
      <span class="set-card-meta client-short"></span>
      <span class="set-card-meta rule-row-scope client-url"></span>`}
    <div class="set-card-actions"></div></div><div class="client-pair" style="display:none"></div><div class="set-card-body"></div>`;
  list()?.append(el);
  drawActions(id);
  drawBody(id);
}

/** Bring a card in line with its client, leaving what is being typed on it. */
function sync(c: TorrentClient): void {
  const card = cardOf(c.id);
  if (!card) return;
  const put = (part: string, says: string) => { const el = card.querySelector(part); if (el) el.textContent = says; };
  card.classList.toggle('is-off', !c.enabled);
  const on = card.querySelector('.client-on');
  setSwitch(on, c.enabled);
  on?.setAttribute('aria-label', tr('clients.read', { name: c.name }));
  on?.setAttribute('title', c.enabled ? tr('clients.read_and_counted_with_the') : tr('clients.not_read'));
  setSwitch(card.querySelector('.client-bar'), c.bar);
  const kind = kindOf(c.kind).name;
  put('.set-card-name', c.name);
  put('.client-kind', c.name === kind ? '' : kind);
  put('.client-url', c.url);
  const name = fieldOf(c.id, 'name');
  if (name && document.activeElement !== name) name.value = c.name;
  const fill = (part: string, html: string) => {
    const el = card.querySelector<HTMLElement>(part);
    if (!el) return;
    if (el.dataset['shows'] !== html) keepFocus(() => { el.innerHTML = html; });
    el.dataset['shows'] = html;
    el.style.display = html ? '' : 'none';
  };
  fill('.client-pair', pairHTML(c));
  fill('.client-role', roleHTML(c));
  const role = document.getElementById(`client-${c.id}-role`) as HTMLSelectElement | null;
  if (role) role.value = c.backup_for ?? ''; // a choice that was refused
  card.querySelectorAll<HTMLInputElement>('.qui-inst-toggle').forEach(box => { box.checked = c.instances.includes(Number(box.value)); });
}

/** Bring every card in line with the stored clients. */
function syncAll(): void {
  const clients = appSettings.torrent_clients;
  list()?.querySelectorAll<HTMLElement>('[data-client-card]').forEach(el => {
    const id = el.dataset['clientCard']!;
    if (id !== NEW && !clientOf(id)) { el.remove(); statuses.delete(id); }
  });
  for (const c of clients) { if (cardOf(c.id)) sync(c); else addCard(c.id); }
  const reveal = (id: string, on: boolean) => { const el = document.getElementById(id); if (el) el.style.display = on ? '' : 'none'; };
  reveal('s-clients-none', !clients.length && adding === null);
  reveal('s-clients-add', adding === null);
}

/** Draw the list afresh, with everything closed, and see how each is doing. */
export function renderClients(): void {
  adding = open = asking = null;
  statuses.clear();
  same.clear();
  list()?.replaceChildren();
  syncAll();
  for (const c of appSettings.torrent_clients) void checkClient(c.id);
}

// ── What is done on them ──────────────────────────────────────────────────

/** Changes still to be answered. */
let waiting = 0;

/** Save a change to a client. The cards show what is stored after it, whether
 *  or not it worked. */
async function save(change: () => ReturnType<typeof api.changeClient>): Promise<boolean> {
  waiting++;
  const { ok, status, data } = await inTurn(change).finally(() => { waiting--; });
  if (ok) setTorrentClients(data.torrent_clients ?? []);
  else {
    _deps.toast(data?.error ?? tr('clients.yata_didnt_answer_so_this'), 'error');
    if (status === 404) await _deps.loadSettings(); // removed in another tab
  }
  if (!waiting) syncAll(); // or an instance ticked meanwhile would be unticked
  if (ok) _deps.refreshBars();
  return ok;
}

/** Delete a client. Its backup is one like the others from then on. */
async function remove(id: string): Promise<void> {
  const backups = appSettings.torrent_clients.filter(c => c.backup_for?.split('/')[0] === id);
  if (!await save(() => api.removeClient(id))) return;
  for (const c of backups) if (clientOf(c.id)?.enabled) _deps.toast(tr('clients.was_its_backup_and_counts', { name: c.name }), 'success');
}

async function toggle(id: string): Promise<void> {
  if (!await save(() => api.changeClient(id, { enabled: !clientOf(id)?.enabled }))) return;
  setStatus(id, NO_STATUS);
  await checkClient(id);
  if (clientOf(id)?.kind === 'qui') _deps.refreshBars(); // now that its instances have names
}

/** Connect with what is entered on a card, new or not. */
export async function connect(id: string): Promise<void> {
  const kind = id === NEW ? adding : clientOf(id)?.kind;
  if (!kind || connecting.has(id)) return;
  const typed = (name: string) => fieldOf(id, name)?.value ?? '';
  const login = { url: typed('url').trim(), username: typed('username'), password: typed('password') };
  if (!login.url) { say(id, tr('clients.enter_its_address_first'), 'amber'); return; }
  const buttons = [...cardOf(id)?.querySelectorAll<HTMLButtonElement>('[data-click="connectClient"], [data-click="cancelNewClient"], [data-click="chooseClientKind"]') ?? []];
  connecting.add(id);
  tries.set(id, (tries.get(id) ?? 0) + 1);
  same.delete(id);
  buttons.forEach(b => { b.disabled = true; });
  say(id, tr('clients.connecting'), '');
  try {
    const { ok, status, data } = await inTurn(() => id === NEW ? api.addClient(kind, login) : api.changeClient(id, login));
    if (!ok) {
      say(id, status ? connectProblem(kind, data?.error ?? 'bad_reply') : tr('clients.yata_didnt_answer_reload_the'), 'red');
      return;
    }
    setTorrentClients(data.torrent_clients ?? []);
    const c = clientOf(data.id ?? '');
    if (!c) return;
    if (id === NEW) { setAdding(null); show(c.id); }
    for (const name of ['url', 'username', 'password'] as const) { const el = fieldOf(c.id, name); if (el) el.value = c[name]; }
    syncAll();
    setStatus(c.id, { short: tr('clients.connected'), text: tr('clients.connected_to', { name: kindOf(kind).name, version: data.version ?? '' }).trim(), colour: 'green' });
    if (kind === 'qui') {
      showInstances(c.id, await readInstances(c.id) && unread());
      syncAll(); // a backup is named after one
    }
    _deps.refreshBars();
    // A qui can turn out to manage any of those read directly.
    for (const x of kind === 'qui' ? appSettings.torrent_clients : [c]) void lookForSame(x.id);
  } finally {
    connecting.delete(id);
    buttons.forEach(b => { b.disabled = false; });
  }
}

/** Open a client's options, closing those of another. */
function show(id: string | null): void {
  const was = open;
  open = id;
  asking = null;
  for (const x of new Set([was, id])) if (x) { drawActions(x); drawBody(x); }
}

function ask(id: string | null): void {
  const was = asking;
  asking = id;
  for (const x of [was, id]) if (x) drawActions(x);
}

/** Show the card for a new client of this kind, or take it away. */
function setAdding(kind: ClientKind | null): void {
  adding = kind;
  statuses.delete(NEW);
  if (kind === null) cardOf(NEW)?.remove();
  syncAll();
  if (kind === null) return;
  if (cardOf(NEW)) drawBody(NEW); else addCard(NEW);
}

export function initClients(deps: ClientsDeps): void {
  _deps = deps;
  const idOf = (el: HTMLElement) => el.dataset['client']!;
  registerActions('click', {
    addTorrentClient: () => { setAdding('qui'); cardOf(NEW)?.querySelector<HTMLElement>('.seg-btn')?.focus(); },
    chooseClientKind: el => setAdding(el.dataset['kind'] as ClientKind),
    cancelNewClient: () => { setAdding(null); document.getElementById('s-clients-add')?.focus(); },
    connectClient: el => { void connect(idOf(el)); },
    toggleClient: el => { void toggle(idOf(el)); },
    toggleClientBar: el => { const id = idOf(el); void save(() => api.changeClient(id, { bar: !clientOf(id)?.bar })); },
    editClient: el => { const id = idOf(el); show(id); void checkClient(id); void lookForSame(id); },
    closeClient: () => show(null),
    askDeleteClient: el => ask(idOf(el)),
    keepClient: () => ask(null),
    deleteClient: el => { const id = idOf(el); ask(null); void remove(id); },
    makeBackup: el => { const id = idOf(el); void save(() => api.changeClient(id, { backup_for: same.get(id) })); },
    reloadInstances: el => { void checkClient(idOf(el)); },
  });
  registerActions('change', {
    renameClient: el => { const id = idOf(el); void save(() => api.changeClient(id, { name: (el as HTMLInputElement).value })); },
    chooseRole: el => { const id = idOf(el); void save(() => api.changeClient(id, { backup_for: (el as HTMLSelectElement).value })); },
    chooseInstances: el => {
      const id = idOf(el);
      const ticked = cardOf(id)!.querySelectorAll<HTMLInputElement>('.qui-inst-toggle:checked');
      const instances = [...ticked].map(box => Number(box.value));
      void save(() => api.changeClient(id, { instances }));
    },
  });
  registerActions('keydown', {
    connectClientOnEnter: (el, e) => { if ((e as KeyboardEvent).key === 'Enter') void connect(idOf(el)); },
  });
}

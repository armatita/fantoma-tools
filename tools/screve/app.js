/* Screve — the interface, saving, history and folders.
 *
 * Text reaches the page as text, never as HTML. Nothing here uses the network.
 *
 * Three rules about losing work:
 *  1. A save never overwrites something this tab has not seen (see storeProject).
 *  2. Whatever is about to be replaced goes to the History first.
 *  3. When it is not clear which version should stay, the author is asked.
 */
(() => {
'use strict';
const S = globalThis.Screve, TEXT = globalThis.ScreveText;
const $ = (sel, root = document) => root.querySelector(sel);
const REMIND = 7;                          // days without a copy before the header says so
const PREFIX = 'fantoma:screve:';           // storage is shared by every tool on the same site
const VERSION_EVERY = 10 * 60e3;

const app = {
  lang: 'pt', list: [], p: null, view: 'manuscript', sel: {}, focus: false, reading: false,
  margin: 'notes', noteFilter: { show: 'open', reader: '', type: '', pattern: '' }, upTo: '',
  carets: new Map(), versionAt: 0, lastVersion: null, savedAt: null,
  folder: null, pending: null, banners: {},
};

/* ───────────── small tools ───────────── */

const prefs = {
  get(k) { try { return localStorage.getItem(PREFIX + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(PREFIX + k, v); } catch { /* only a preference */ } },
};
const t = (key, params = {}) => (TEXT[app.lang][key] ?? key).replace(/\{(\w+)\}/g, (_, k) => params[k] ?? '');
const locale = () => (app.lang === 'pt' ? 'pt-PT' : 'en-GB');
const num = n => n.toLocaleString(locale());
const words = n => (n === 1 ? t('word1') : t('words', { n: num(n) }));
const scenesN = n => (n === 1 ? t('scene1') : t('nScenes', { n: num(n) }));
const when = iso => new Date(iso).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' });
const titleOf = p => p.title.trim() || t('untitled');

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  let value;
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') value = v;
    else if (k === 'checked') el.checked = true;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid);
  if (value !== undefined) el.value = value;
  return el;
}
const button = (label, onclick, cls = '', title) => h('button', { type: 'button', class: cls, onclick, title }, label);

let toastTimer = 0;
function toast(message, { action, ms = 4500 } = {}) {
  const el = $('#toast');
  el.replaceChildren(h('span', {}, message), action ? button(action.label, () => { hideToast(); action.run(); }) : '');
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, action ? 9000 : ms);
}
function hideToast() { clearTimeout(toastTimer); $('#toast').classList.remove('show'); }

/* Resolves to the chosen button's value, or null if closed. */
function ask(title, body, buttons, cls = '') {
  return new Promise(done => {
    let answer = null;
    const d = h('dialog', { 'aria-label': title, class: cls }, h('h2', {}, title), body,
      h('div', { class: 'row' }, buttons.map(b => button(b.label, () => { answer = b.value; d.close(); }, b.cls || ''))));
    d.addEventListener('close', () => { d.remove(); done(answer); });
    document.body.append(d);
    d.showModal();
  });
}

function download(name, data, type) {
  const url = URL.createObjectURL(new Blob([data].flat(), { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
function pick(accept, multiple = false) {
  return new Promise(done => {
    const input = h('input', { type: 'file', accept, multiple, hidden: true });
    input.addEventListener('change', () => { done([...input.files]); input.remove(); });
    input.addEventListener('cancel', () => { done([]); input.remove(); });
    document.body.append(input);
    input.click();
  });
}
const dataURL = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
function fromDataURL(url, type) {
  const bin = atob(String(url).slice(String(url).indexOf(',') + 1));
  return new Blob([Uint8Array.from(bin, c => c.charCodeAt(0))], { type });
}
const guard = fn => async (...a) => { try { return await fn(...a); } catch (e) { console.error(e); toast(t('failed', { error: e.message || e })); } };

/* ───────────── storage ───────────── */

const db = {
  open() {
    return new Promise((ok, no) => {
      const r = indexedDB.open('fantoma:screve', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore('projects', { keyPath: 'id' });
        d.createObjectStore('blobs', { keyPath: 'id' }).createIndex('projectId', 'projectId');
        d.createObjectStore('versions', { keyPath: 'id' }).createIndex('projectId', 'projectId');
        d.createObjectStore('folders');                       // text id → { handle, synced }
      };
      r.onsuccess = () => { db.it = r.result; ok(); };
      r.onerror = () => no(r.error);
    });
  },
  run(stores, mode, fn) {
    return new Promise((ok, no) => {
      const tx = db.it.transaction(stores, mode);
      let out;
      tx.oncomplete = () => ok(out);
      tx.onerror = tx.onabort = () => no(tx.error || new Error('aborted'));
      fn(name => tx.objectStore(name), v => { out = v; });
    });
  },
  get: (s, k) => db.run([s], 'readonly', (st, set) => { st(s).get(k).onsuccess = e => set(e.target.result); }),
  all: s => db.run([s], 'readonly', (st, set) => { st(s).getAll().onsuccess = e => set(e.target.result); }),
  keys: s => db.run([s], 'readonly', (st, set) => { st(s).getAllKeys().onsuccess = e => set(e.target.result); }),
  of: (s, id) => db.run([s], 'readonly', (st, set) => { st(s).index('projectId').getAll(id).onsuccess = e => set(e.target.result); }),
  put: (s, v, k) => db.run([s], 'readwrite', st => { k === undefined ? st(s).put(v) : st(s).put(v, k); }),
  del: (s, ...keys) => db.run([s], 'readwrite', st => { for (const k of keys) st(s).delete(k); }),
};

/* Write only if nobody saved since `base`. Checked and written in one step, so two tabs cannot interleave.
   Returns the stored project when it is newer than ours, or null when ours was written. */
const storeProject = (copy, base) => db.run(['projects'], 'readwrite', (st, set) => {
  st('projects').get(copy.id).onsuccess = e => {
    const there = e.target.result;
    if (there && there.rev !== base) set(there); else { st('projects').put(copy); set(null); }
  };
});

const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(PREFIX + 'saved') : null;
const tell = msg => channel && channel.postMessage(msg);

/* ───────────── saving ───────────── */

let dirty = false, writing = false, saveTimer = 0, saving = Promise.resolve();

function touch() {
  dirty = true;
  hideToast();                               // an Undo offered before this change no longer fits
  showStatus();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 400);
}
function save() {
  clearTimeout(saveTimer);
  saving = saving.then(saveNow);
  return saving;
}
async function saveNow() {
  while (dirty && app.p && !app.banners.tab) {
    const p = app.p, copy = S.clone(p);
    copy.rev = p.rev + 1;
    copy.updated = new Date().toISOString();
    dirty = false;
    writing = true;
    try {
      const newer = await storeProject(copy, p.rev);
      if (newer) { dirty = true; tabConflict(); break; }
      p.rev = copy.rev; p.updated = copy.updated;
      app.savedAt = new Date();
      if (app.banners.save) setBanner('save', null);
      const entry = app.list.find(x => x.id === p.id);
      if (!entry) app.list.unshift({ id: p.id, title: p.title });
      else if (entry.title !== p.title) entry.title = p.title;
      tell({ saved: p.id, rev: p.rev });
      folderSoon();
    } catch (e) {
      console.error(e);
      dirty = true;
      setBanner('save', { text: () => t('saveFailed', { error: e.name || e.message }), buttons: () => [button(t('saveCopy'), guard(saveCopy), 'primary'), button(t('tryAgain'), save)] });
      break;
    } finally { writing = false; }
  }
  showStatus();
}

/* True once everything is safely stored and it is fine to open something else. */
async function settled() {
  await save();
  return !dirty && !app.banners.tab;
}

function showStatus() {
  const el = $('#status');
  if (!el) return;
  const bad = !!(app.banners.tab || app.banners.save || !db.it);
  el.classList.toggle('bad', bad);
  const at = app.savedAt || (app.folder && app.folder.savedAt);
  const time = at && at.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
  const f = app.folder;
  el.textContent = bad ? t('notSaved') : dirty ? t('saving') : !time ? '' : f && f.savedAt ? t('savedFolder', { time }) : t('saved', { time });
}

function setBanner(kind, b) {
  if (b) app.banners[kind] = b; else delete app.banners[kind];
  drawBanner();
  showStatus();
}
function drawBanner() {
  const b = app.banners.tab || app.banners.folder || app.banners.save || app.banners.storage;
  $('#banner').replaceChildren(...(b ? [h('p', {}, b.text()), ...b.buttons()] : []));
}

/* ───────────── two tabs ───────────── */

function adopt(stored) {
  app.p = S.normalize(stored);
  dirty = false;
  render();
}

async function newerElsewhere() {
  const p = app.p;
  if (!p || app.banners.tab) return;
  await saving;
  if (dirty || writing || app.p !== p) return;           // our own save will notice, and ask
  const there = await db.get('projects', p.id);
  if (!there || there.rev <= p.rev || dirty || writing || app.p !== p) return;
  adopt(there);
  toast(t('tabUpdated'));
}

function tabConflict() {
  const p = app.p;
  const settle = mine => guard(async () => {
    const there = await db.get('projects', p.id);
    if (there) {
      const other = S.normalize(there);
      await keepVersion('tab', fullState(mine ? other : p));
      if (mine) addReview(p, other); else addReview(there, p);
    }
    if (mine || !there) { p.rev = there ? there.rev : p.rev; setBanner('tab', null); dirty = true; await save(); } else { setBanner('tab', null); adopt(there); touch(); }
    if (app.view === 'history') render();
  });
  setBanner('tab', { text: () => t('tabBoth'), buttons: () => [button(t('useThis'), settle(true)), button(t('useOther'), settle(false))] });
}

if (channel) channel.onmessage = guard(async ({ data }) => {
  if (data.deleted) {
    app.list = app.list.filter(x => x.id !== data.deleted);
    if (app.p && app.p.id === data.deleted && !dirty) { closeText(); toast(t('tabDeleted')); }
    return render();
  }
  if (app.p && data.saved === app.p.id) return newerElsewhere();
  await readList();
  drawHeader();
});

/* ───────────── versions ───────────── */

const layersOf = p => S.clone(Object.fromEntries(Object.keys(S.LAYERS).map(k => [k, p[k]])));
const reviewOf = p => S.clone(Object.fromEntries(S.REVIEW.map(k => [k, p[k]])));
const fullState = p => ({ ...S.textState(p), layers: layersOf(p), review: reviewOf(p) });
/* Bring in what `from` has and `p` does not. Reports and notes only add up, so none is lost in a choice between two versions. */
function addReview(p, from) {
  for (const k of S.REVIEW) for (const x of (from && from[k]) || []) if (!p[k].some(y => y.id === x.id)) p[k].push(S.clone(x));
}
const filesIn = state => (state.layers ? S.attached({ ...state.layers, requests: (state.review || {}).requests }) : []);

/* Returns false when it would only repeat the latest version. */
async function keepVersion(reason, state) {
  const p = app.p;
  const sig = S.signature(state) + (state.layers ? S.hash(JSON.stringify([state.layers, state.review])) : '');
  const last = app.lastVersion;
  if (last && last.sig === sig) {
    if (reason !== 'manual' || last.reason === 'manual') return false;
    const v = await db.get('versions', last.id);
    if (v) { await db.put('versions', { ...v, reason }); last.reason = reason; return true; }
  }
  const v = { id: S.uid(), projectId: p.id, at: new Date().toISOString(), reason, sig,
    words: state.scenes.reduce((n, s) => n + S.sceneWords(s), 0), state };
  await db.put('versions', v);
  if (app.p && app.p.id === p.id) app.lastVersion = { id: v.id, sig, reason };
  return true;
}

/* Called before a change is applied, so that what is kept is the text as it was. */
function beforeEdit() {
  const p = app.p, now = Date.now();
  if (now - app.versionAt < VERSION_EVERY || !db.it) return;
  app.versionAt = now;
  if (!p.scenes.some(s => S.sceneWords(s))) return;
  keepVersion('auto', S.textState(p)).catch(e => { console.error(e); app.versionAt = 0; });
}

async function markVersion() {
  if (!app.p) return;
  await save();
  const kept = await keepVersion('manual', S.textState(app.p));
  if (app.view === 'history') render();
  toast(t(kept ? 'versionMarked' : 'versionSame'));
}

/* Any change to the set of scenes: keep the text first, then offer to undo. */
let working = false;
async function change(reason, message, fn) {
  if (working) return;
  working = true;
  try {
    const p = app.p;
    await keepVersion(reason, S.textState(p));
    const scenes = S.clone(p.scenes), events = S.clone(p.events), sel = app.sel.scene;
    const result = fn(p);
    if (!result) return;
    if (result.id && p.scenes.some(s => s.id === result.id)) app.sel.scene = result.id;
    touch();
    render();
    if (message) toast(t(message), { action: { label: t('undo'), run: () => {
      if (app.p !== p) return;
      p.scenes = scenes; p.events = events; app.sel.scene = sel;
      touch(); render(); toast(t('didUndo'));
    } } });
  } catch (e) { console.error(e); toast(t('failed', { error: e.message })); } finally { working = false; }
}

/* ───────────── opening and closing texts ───────────── */

async function readList() {
  app.list = (await db.all('projects')).sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')))
    .map(p => ({ id: p.id, title: p.title }));
}

function closeText() {
  unlinkFolder();
  app.p = null; app.pending = null; app.lastVersion = null;
  delete app.banners.tab; delete app.banners.save;
  drawBanner();
}

async function openText(id, { check = true } = {}) {
  if (check && app.p && !(await settled())) { drawBanner(); return drawHeader(); }
  rememberCaret();
  const stored = await db.get('projects', id);
  closeText();
  if (!stored) return render();
  app.p = S.normalize(stored);
  Object.assign(app, { versionAt: 0, savedAt: null, reading: false, sel: { scene: prefs.get('scene:' + id) }, upTo: '', margin: prefs.get('margin') || 'notes', noteFilter: { show: 'open', reader: '', type: '', pattern: '' } });
  dirty = false;
  prefs.set('last', id);
  render();
  await tidy(app.p);
  const rec = await db.get('folders', id);
  if (!rec || !app.p || app.p.id !== id) return;
  if (await allowed(rec.handle)) linkFolder(rec.handle);
  else { app.pending = rec.handle; drawHeader(); }
}

/* Thin old automatic versions and drop attached files nothing refers to any more. */
async function tidy(p) {
  const versions = await db.of('versions', p.id);
  const drop = new Set(S.versionsToDrop(versions));
  if (drop.size) await db.del('versions', ...drop);
  const last = versions.filter(v => !drop.has(v.id)).sort((a, b) => b.at.localeCompare(a.at))[0];
  if (last && app.p === p && !app.lastVersion) app.lastVersion = { id: last.id, sig: last.sig, reason: last.reason };
  const used = new Set([...S.attached(p), ...versions.flatMap(v => filesIn(v.state))].map(f => f.id));
  const loose = (await db.of('blobs', p.id)).filter(b => !used.has(b.id)).map(b => b.id);
  if (loose.length && app.p === p) await db.del('blobs', ...loose);
}

async function addText(p) {
  p.updated = new Date().toISOString();
  await db.put('projects', p);
  await readList();
  tell({ saved: p.id, rev: p.rev });
  app.view = 'manuscript';
  await openText(p.id, { check: false });
}

const langSelect = value => h('select', { value }, h('option', { value: 'pt' }, t('portuguese')), h('option', { value: 'en' }, t('english')));

async function newText() {
  if (app.p && !(await settled())) return;
  const title = h('input', { type: 'text', autofocus: true }), lang = langSelect(app.lang);
  const go = await ask(t('start'), h('form', { onsubmit: e => { e.preventDefault(); $('dialog .primary').click(); } },
    h('label', { class: 'field' }, h('span', { class: 'label' }, t('title')), title),
    h('label', { class: 'field' }, h('span', { class: 'label' }, t('textLang')), lang)),
  [{ label: t('cancel'), value: false }, { label: t('create'), value: true, cls: 'primary' }]);
  if (!go) return;
  const name = title.value.trim() || t('untitled');
  await addText(S.newProject({ title: name, lang: lang.value, front: `# ${name}\n\n` }));
}

function decode(bytes) {
  try { return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), old: false }; } catch {
    return { text: new TextDecoder('windows-1252').decode(bytes), old: true };
  }
}

async function importText() {
  if (app.p && !(await settled())) return;
  const [file] = await pick('.md,.markdown,.txt,text/plain,text/markdown');
  if (file) await importFile(file);
}
async function importFile(file) {
  const { text, old } = decode(await file.arrayBuffer());
  const { mixed, ...parts } = S.parseText(text, file.name.replace(/\.[^.]+$/, ''));
  const p = S.newProject(parts);
  await addText(p);
  toast([t('imported', { title: titleOf(p), scenes: scenesN(p.scenes.length), words: words(p.scenes.reduce((n, s) => n + S.sceneWords(s), 0)) }),
    mixed && t('importedMixed'), old && t('importedOld')].filter(Boolean).join('\n'), { ms: 7000 });
}

const fileName = p => S.slug(p.title) || 'texto';
const exportText = () => download(`${fileName(app.p)}.md`, S.joinText(app.p, { file: true }), 'text/markdown;charset=utf-8');

/* One text with everything that belongs to it. */
async function copyOf(p) {
  const blobs = [], used = new Set(S.attached(p).map(f => f.id)), versions = await db.of('versions', p.id);
  for (const v of versions) for (const f of filesIn(v.state)) used.add(f.id);
  for (const b of await db.of('blobs', p.id)) if (used.has(b.id)) blobs.push({ id: b.id, name: b.name, type: b.type, data: await dataURL(b.blob) });
  return { format: 'screve-copy', version: 1, project: p, blobs, versions };
}
async function saveCopy() {
  const p = app.p;
  let copy = { format: 'screve-copy', version: 1, project: p, blobs: [], versions: [] }, whole = true;
  // If storage is failing, the text itself still gets out.
  try { copy = await copyOf(p); } catch (e) { console.error(e); whole = false; }
  download(`${fileName(p)}.screve.json`, JSON.stringify(copy, null, 1), 'application/json');
  toast(t(whole ? 'copySaved' : 'copyPartly'), { ms: whole ? 4000 : 9000 });
}

/* Every text in this browser, in one file. */
async function saveAll() {
  if (app.p && !(await settled())) return;
  const at = new Date(), two = n => String(n).padStart(2, '0'), parts = [`{"format":"screve-backup","version":1,"date":"${at.toISOString()}","texts":[`];
  const list = await db.all('projects');
  for (const [i, p] of list.entries()) parts.push((i ? ',\n' : '\n') + JSON.stringify(await copyOf(S.normalize(p))));
  parts.push('\n]}\n');
  download(`screve-${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}.json`, parts, 'application/json');
  prefs.set('backup', at.toISOString());
  await checkBackup();
  toast(t('allSaved', { n: list.length }), { ms: 7000 });
}

/* Days that work has been waiting for a copy. Texts kept in a folder already have one. */
async function checkBackup() {
  const last = prefs.get('backup') || '', kept = new Set(await db.keys('folders'));
  const loose = (await db.all('projects')).filter(p => !kept.has(p.id) && String(p.updated || '') > last);
  const since = last || loose.map(p => p.created || p.updated).sort()[0];
  app.backupDays = loose.length ? Math.floor((Date.now() - new Date(since)) / 864e5) : 0;
  drawHeader();
}

async function openCopy() {
  if (app.p && !(await settled())) return;
  const [file] = await pick('.json,application/json');
  if (file) await openCopyFile(file);
}
async function openCopyFile(file) {
  let data, copy;
  try {
    data = JSON.parse(await file.text());
    if (data.format === 'screve-backup' && Array.isArray(data.texts)) return openAll(data);
    copy = readCopy(data);
  } catch (e) { return toast(t(e.message === 'newer' ? 'newerFile' : 'badFile', { name: file.name })); }
  const here = await db.get('projects', copy.p.id);
  let how = '';
  if (here) {
    how = await ask(t('existsAsk', { title: titleOf(here) }), h('p', {}, t('existsBody')),
      [{ label: t('cancel'), value: null }, { label: t('replace'), value: 'replace' }, { label: t('keepBoth'), value: 'both', cls: 'primary' }]);
    if (!how) return;
  }
  const p = await storeCopy(copy, how);
  await readList();
  app.view = 'manuscript';
  await openText(p.id, { check: false });
  toast(t('opened', { title: titleOf(p) }));
}

function readCopy(data) {
  if (!data || data.format !== 'screve-copy') throw new Error('format');
  if (data.version > 1) throw new Error('newer');
  return { p: S.normalize(data.project), blobs: data.blobs || [], versions: data.versions || [] };
}

/* `how`: 'both' puts the copy beside the text that is here; 'replace' puts it in its place, and what was here goes to the History. */
async function storeCopy({ p, blobs, versions }, how) {
  const here = await db.get('projects', p.id);
  if (here && how === 'both') {
    const ids = new Map(blobs.map(b => [b.id, S.uid()]));
    const fix = files => { for (const f of files) f.id = ids.get(f.id) || f.id; };
    S.setTitle(p, t('copySuffix', { title: titleOf(p) }));
    p.id = S.uid(); fix(S.attached(p));
    for (const v of versions) fix(filesIn(v.state));
    blobs = blobs.map(b => ({ ...b, id: ids.get(b.id) }));
    versions = versions.map(v => ({ ...v, id: S.uid() }));
  } else if (here) {
    const state = fullState(S.normalize(here));
    await db.put('versions', { id: S.uid(), projectId: p.id, at: new Date().toISOString(), reason: 'replace', sig: S.signature(state) + 'r',
      words: state.scenes.reduce((n, s) => n + S.sceneWords(s), 0), state });
    p.rev = here.rev + 1;
  }
  for (const b of blobs) await db.put('blobs', { id: b.id, projectId: p.id, name: b.name, type: b.type, blob: fromDataURL(b.data, b.type) });
  for (const v of versions) await db.put('versions', { ...v, projectId: p.id });
  p.updated = new Date().toISOString();
  await db.put('projects', p);                              // last: it is what makes the rest count
  tell({ saved: p.id, rev: p.rev });
  return p;
}

/* A copy of everything: say what is in it, and touch nothing until the author has chosen. */
async function openAll(data) {
  if (data.version > 1) return toast(t('newerFile'));
  const same = p => JSON.stringify({ ...p, rev: 0, updated: '' }), found = [];
  let bad = 0;
  for (const x of data.texts) {
    let copy;
    try { copy = readCopy(x); } catch { bad++; continue; }
    const here = await db.get('projects', copy.p.id), now = here && S.normalize(here);
    found.push({ copy, now, state: !now ? 'new' : same(now) === same(copy.p) ? 'same' : 'differs' });
  }
  const count = k => found.filter(x => x.state === k).length;
  const body = [h('p', {}, t('allFrom', { date: when(data.date) })),
    h('ul', { class: 'texts' }, found.map(x => h('li', {}, h('b', {}, titleOf(x.copy.p)), ' ', h('span', { class: 'muted' },
      t('all_' + x.state, { here: x.now ? when(x.now.updated) : '', there: when(x.copy.p.updated) }))))),
    bad > 0 && h('p', { class: 'tag changed' }, t('allBad', { n: bad })), count('differs') > 0 && h('p', {}, t('existsBody'))];
  const how = await ask(t('allTitle'), body, count('differs') ? [{ label: t('cancel'), value: null }, { label: t('replace'), value: 'replace' }, { label: t('keepBoth'), value: 'both', cls: 'primary' }]
    : count('new') ? [{ label: t('cancel'), value: null }, { label: t('bringIn'), value: 'new', cls: 'primary' }] : [{ label: t('close'), value: null, cls: 'primary' }]);
  if (!how) return;
  if (app.p && !(await settled())) return;
  const open = app.p && app.p.id;
  let last;
  for (const x of found) if (x.state !== 'same') last = await storeCopy(x.copy, how);
  await readList();
  await openText(open || last.id, { check: false });
  await checkBackup();
  toast(t('allDone', { n: count('new') + count('differs') }));
}

async function deleteText() {
  const p = app.p;
  if (!(await ask(t('deleteAsk', { title: titleOf(p) }), h('p', {}, t('deleteBody')),
    [{ label: t('cancel'), value: false, cls: 'primary' }, { label: t('delete'), value: true, cls: 'danger' }]))) return;
  await saving;
  dirty = false;
  closeText();
  await db.run(['projects', 'folders', 'blobs', 'versions'], 'readwrite', st => {
    st('projects').delete(p.id); st('folders').delete(p.id);
    for (const s of ['blobs', 'versions']) st(s).index('projectId').openKeyCursor(p.id).onsuccess = e => {
      const c = e.target.result; if (c) { st(s).delete(c.primaryKey); c.continue(); }
    };
  });
  tell({ deleted: p.id });
  await readList();
  if (app.list[0]) await openText(app.list[0].id, { check: false }); else render();
}

/* ───────────── folders ─────────────
 *
 * For every file three things are compared: what the folder has, what Screve has, and what the
 * folder had when they last agreed (`synced`). Changed only here: write. Changed only there: read.
 * Changed in both: ask. Only one tab at a time writes to a folder (a Web Lock decides which).
 */

const allowed = async (handle, request = false) => {
  const how = { mode: 'readwrite' };
  if ((await handle.queryPermission(how)) === 'granted') return true;
  return request && (await handle.requestPermission(how)) === 'granted';
};

function folderIO(root) {
  const dir = async (path, create) => { let d = root; for (const part of path.split('/').slice(0, -1)) d = await d.getDirectoryHandle(part, { create }); return d; };
  const file = async path => {
    try { return await (await (await dir(path)).getFileHandle(path.split('/').pop())).getFile(); } catch (e) {
      if (e.name !== 'NotFoundError') throw e;
      await root.keys().next();                 // tells "no such file" from "the folder itself is gone"
      return null;
    }
  };
  return {
    file,
    read: async path => { const f = await file(path); return f && f.text(); },
    async write(path, data) {
      const w = await (await (await dir(path, true)).getFileHandle(path.split('/').pop(), { create: true })).createWritable();
      await w.write(data); await w.close();
      return (await file(path)).lastModified;
    },
    async remove(path) { try { await (await dir(path)).removeEntry(path.split('/').pop()); } catch (e) { if (e.name !== 'NotFoundError') throw e; } },
    async list(path) {
      const names = [];
      try { for await (const [name, x] of (await dir(path + '/')).entries()) if (x.kind === 'file' && !name.startsWith('.')) names.push(name); } catch (e) { if (e.name !== 'NotFoundError') throw e; }
      return names;
    },
    async empty() { for await (const name of root.keys()) if (!name.startsWith('.')) return false; return true; },
  };
}

function linkFolder(handle) {
  unlinkFolder();
  const id = app.p.id;
  const f = app.folder = { id, handle, io: folderIO(handle), synced: {}, read: new Map(), owner: false, savedAt: null };
  app.pending = null;
  drawHeader();
  const own = async () => {
    if (f.closed) return;
    f.synced = ((await db.get('folders', id)) || {}).synced || {};
    f.owner = true;
    drawHeader();
    await syncFolder();
    if (!f.closed) await new Promise(done => { f.release = done; });
  };
  // Where locks are not available (some ways of opening a local file), carry on without them.
  const lock = navigator.locks ? navigator.locks.request(`${PREFIX}folder:${id}`, own) : own();
  lock.catch(e => { console.error(e); if (!f.owner) own().catch(x => console.error(x)); });
  return f;
}
function unlinkFolder() {
  const f = app.folder;
  if (!f) return;
  f.closed = true;
  if (f.release) f.release();
  clearTimeout(f.timer);
  app.folder = null;
  delete app.banners.folder;
  drawBanner();
}
const remember = f => db.put('folders', { handle: f.handle, synced: f.synced }, f.id);

function folderSoon() {
  const f = app.folder;
  if (!f || !f.owner) return;
  clearTimeout(f.timer);
  f.timer = setTimeout(syncFolder, 1000);
}

/* Look at the folder and do whatever is needed. Runs one at a time; a request during a run repeats it. */
async function syncFolder() {
  const f = app.folder;
  if (!f || !f.owner || f.closed || app.banners.folder || app.banners.tab) return;
  if (f.busy) { f.again = true; return; }
  f.busy = true;
  try {
    do { f.again = false; await syncOnce(f); } while (f.again && !f.closed && !app.banners.folder);
  } catch (e) {
    if (!f.closed) {
      console.error(e);
      if (e.name === 'NotAllowedError') { const handle = f.handle; unlinkFolder(); app.pending = handle; drawHeader(); } else {
        setBanner('folder', { text: () => t('folderFailed', { error: e.message }), buttons: () => [
          button(t('tryAgain'), () => { setBanner('folder', null); syncFolder(); }, 'primary'), button(t('stopFolder'), guard(stopFolder))] });
      }
    }
  } finally { f.busy = false; }
}

const GUIDES = ['README.md', 'AGENTS.md', 'CLAUDE.md'];
const OLD_README = '1jejqe5pfdo.cv';               // the one written before there were readers, safe to replace

async function syncOnce(f) {
  await readInbox(f);
  if (f.closed || app.banners.tab) return;
  const p = app.p, files = S.toFolder(p), ours = new Map([...files].map(([k, v]) => [k, S.hash(v)]));
  const paths = new Set([...ours.keys(), ...Object.keys(f.synced).filter(k => !S.isAsset(k))]);
  const there = new Map();
  for (const path of paths) {
    const file = await f.io.file(path);
    if (!file) { there.set(path, null); continue; }
    // Read again only what has a new date. What is remembered is what was read, not what was last agreed.
    let last = f.read.get(path);
    if (!last || last.at !== file.lastModified) f.read.set(path, last = { at: file.lastModified, hash: S.hash(await file.text()) });
    there.set(path, last.hash);
  }
  if (f.closed || app.p !== p) return;
  for (const path of GUIDES) if (there.get(path)) {
    f.synced[path] = there.get(path);
    if (there.get(path) !== OLD_README) paths.delete(path);          // the author may edit them
  }

  if (there.get('story.json') && there.get('story.json') !== f.synced['story.json']) {
    let id = null;
    try { id = JSON.parse(await f.io.read('story.json')).id; } catch { /* reported below, as a damaged file */ }
    if (id && id !== p.id) {
      const name = f.handle.name;
      unlinkFolder(); await db.del('folders', p.id); drawHeader();
      return toast(t('folderWrong', { name }), { ms: 8000 });
    }
  }
  let theirs = false, mine = false;
  for (const path of paths) {
    const a = ours.get(path) ?? null, d = there.get(path) ?? null, s = f.synced[path] ?? null;
    if (d !== s && d !== a) theirs = true;
    if (a !== s && a !== d) mine = true;
  }
  if (theirs) return mine ? folderConflict(f, there) : readFolder(f, there);

  // Write what changed. story.json comes last in `files`; old scene files go only after it.
  let wrote = false;
  for (const a of S.attached(p)) {
    const path = S.assetPath(a);
    if (f.synced[path]) continue;
    const rec = await db.get('blobs', a.id);
    if (rec) { await f.io.write(path, rec.blob); f.synced[path] = 'asset'; wrote = true; }
  }
  for (const [path, text] of files) {
    if (there.get(path) !== ours.get(path) && paths.has(path)) {
      if (f.closed) return;
      f.read.set(path, { at: await f.io.write(path, text), hash: ours.get(path) }); wrote = true;
    }
    if (paths.has(path) && f.synced[path] !== ours.get(path)) { f.synced[path] = ours.get(path); wrote = true; }
  }
  const current = new Set(S.attached(p).map(S.assetPath));
  for (const path of Object.keys(f.synced)) if (path.startsWith('requests/') && !current.has(path)) { await f.io.remove(path); delete f.synced[path]; wrote = true; }
  for (const path of paths) if (!files.has(path)) { await f.io.remove(path); delete f.synced[path]; f.read.delete(path); wrote = true; }
  if (wrote) await remember(f);
  f.savedAt = new Date();
  showStatus();
}

/* Read the folder's version as a project. `seen` collects the hash of every file it is made of. */
async function parseFolder(f, seen = {}) {
  const q = await S.fromFolder(async path => { const text = await f.io.read(path); if (text != null) seen[path] = S.hash(text); return text; });
  return q;
}
function folderDamaged(f, there, e) {
  const path = e.path || 'story.json';
  setBanner('folder', { text: () => (e.message === 'newer' ? t('newerFile') : t('folderBad', { path })), buttons: () => [
    button(t('tryAgain'), () => { setBanner('folder', null); f.read.clear(); syncFolder(); }, 'primary'),
    button(t('overwrite'), guard(() => keepOurs(f, there)))] });
}
function keepOurs(f, there) {
  for (const [path, d] of there) if (d) f.synced[path] = d; else delete f.synced[path];
  setBanner('folder', null);
  return syncFolder();
}

/* Answers left by an agent. A file is removed only when its report is safely stored. */
async function readInbox(f) {
  const p = app.p, done = [], got = [];
  for (const name of await f.io.list('inbox')) {
    const file = /\.(md|markdown|txt)$/i.test(name) && await f.io.file(`inbox/${name}`);
    if (!file || Date.now() - file.lastModified < 1500) continue;                // perhaps still being written
    const raw = decode(await file.arrayBuffer()).text;
    if (f.closed || app.p !== p) return;
    if (!raw.trim()) continue;
    if (!p.reports.some(x => x.source === S.hash(raw))) got.push(await fileAnswer(p, raw, { hint: name.replace(/\.\w+$/, '') }));
    done.push(name);
  }
  if (!done.length || f.closed || app.p !== p) return;
  if (got.length) touch();
  if (!(await settled()) || app.p !== p) return;
  for (const name of done) await f.io.remove(`inbox/${name}`);
  if (got.length) { refresh(); toast(got.map(answered).join('\n'), { action: { label: t('open'), run: () => openReport(got[0].report.id) } }); }
}

async function readFolder(f, there, both = false) {
  const p = app.p, seen = {}, before = JSON.stringify([...S.toFolder(p)]);
  let q;
  try { q = await parseFolder(f, seen); } catch (e) { return folderDamaged(f, there, e); }
  await keepVersion('folder', fullState(p));
  await readAssets(f, q);
  await save();
  if (f.closed || app.p !== p || app.banners.tab) return;
  // Something was typed while we were reading: look again, and it will be treated as a change on both sides.
  if (JSON.stringify([...S.toFolder(p)]) !== before) { f.again = true; return; }
  q.rev = p.rev;
  if (both) addReview(q, p);
  const story = Object.keys(f.synced).filter(k => S.isAsset(k) || GUIDES.includes(k)).map(k => [k, f.synced[k]]);
  f.synced = { ...Object.fromEntries(story), ...seen };
  f.read.clear();
  rememberCaret();
  app.p = q;
  touch(); render();
  await remember(f);
  f.again = true;
  toast(t('folderRead'));
}
async function readAssets(f, q) {
  for (const a of S.attached(q)) {
    if (await db.get('blobs', a.id)) continue;
    const file = await f.io.file(S.assetPath(a));
    if (file) { await db.put('blobs', { id: a.id, projectId: q.id, name: a.name, type: a.type, blob: new Blob([await file.arrayBuffer()], { type: a.type }) }); f.synced[S.assetPath(a)] = 'asset'; }
  }
}

function folderConflict(f, there) {
  setBanner('folder', { text: () => t('folderBoth', { name: f.handle.name }), buttons: () => [
    button(t('useScreve'), guard(async () => {
      let q = null;
      try { q = await parseFolder(f); } catch { /* unreadable: there is nothing to keep */ }
      if (q) { await readAssets(f, q); await keepVersion('disk', fullState(q)); addReview(app.p, q); touch(); }
      await keepOurs(f, there);
      if (app.view === 'history') render();
    })),
    button(t('useFolder'), guard(async () => { setBanner('folder', null); await readFolder(f, there, true); f.again = false; await syncFolder(); }))] });
}

async function pickFolder() {
  if (!window.showDirectoryPicker) { toast(t('needChrome')); return null; }
  try { return await showDirectoryPicker({ id: 'screve', mode: 'readwrite' }); } catch (e) { if (e.name !== 'AbortError') throw e; return null; }
}

async function saveToFolder() {
  const p = app.p;
  let handle = await pickFolder();
  if (!handle) return;
  // In a folder that already has things in it, the text gets a folder of its own.
  const owner = async dir => { const text = await folderIO(dir).read('story.json'); try { return text && JSON.parse(text).id; } catch { return 'other'; } };
  if (!(await folderIO(handle).empty()) && (await owner(handle)) !== p.id) {
    const parent = handle, base = fileName(p);
    for (let n = 1; ; n++) {
      handle = await parent.getDirectoryHandle(n > 1 ? `${base}-${n}` : base, { create: true });
      if (await folderIO(handle).empty() || (await owner(handle)) === p.id) break;
    }
  }
  if (app.p !== p) return;
  unlinkFolder();
  await db.put('folders', { handle, synced: {} }, p.id);
  linkFolder(handle);
  toast(t('folderLinked', { name: handle.name }), { ms: 6000 });
}

async function openFolder() {
  if (app.p && !(await settled())) return;
  const handle = await pickFolder();
  if (!handle) return;
  const f = { io: folderIO(handle), synced: {} };
  // A folder that does not open gets a dialog: a passing message is easy to miss.
  const no = text => ask(t('notOpened', { name: handle.name }), h('p', {}, text), [{ label: t('close'), value: false, cls: 'primary' }]);
  const first = await f.io.read('story.json');
  if (first == null) return no(t('noStoryHere'));
  if (/"format"\s*:\s*"palimpsest-folder"/.test(first)) return openPalimpsest(f, no);
  let q; const seen = {};
  try { q = await parseFolder(f, seen); } catch (e) { return no(e.message === 'newer' ? t('newerFile') : t('cannotRead', { path: e.path || 'story.json' })); }
  const rec = await db.get('folders', q.id), known = rec && (await rec.handle.isSameEntry(handle).catch(() => false));
  const here = await db.get('projects', q.id);
  if (!here) await readAssets(f, q);
  if (!known || !here) await db.put('folders', { handle, synced: here ? {} : { ...seen, ...f.synced } }, q.id);
  if (here) { app.view = 'manuscript'; await openText(q.id, { check: false }); } else await addText(q);
  toast(t('opened', { title: titleOf(q) }));
}

/* A folder of the first version becomes a new text here. The folder itself is left as it is. */
async function openPalimpsest(f, no) {
  let q;
  try { q = await S.fromPalimpsest(f.io.read, f.io.list); } catch (e) { if (!e.path) console.error(e); return no(t('cannotRead', { path: e.path || 'story.json' })); }
  if (await db.get('projects', q.id)) { app.view = 'manuscript'; await openText(q.id, { check: false }); return toast(t('oldAlready', { title: titleOf(q) }), { ms: 7000 }); }
  await readAssets(f, q);
  await addText(q);
  const keep = await ask(t('opened', { title: titleOf(q) }), [h('p', {}, t('oldBrought', { scenes: q.scenes.length, reports: q.reports.length, notes: q.notes.length })), h('p', {}, t('oldKept'))],
    [{ label: t('saveFolder'), value: true }, { label: t('close'), value: false, cls: 'primary' }]);
  if (keep) await saveToFolder();
}

const reconnect = guard(async () => {
  const handle = app.pending;
  if (!handle) return;
  if (await allowed(handle, true)) linkFolder(handle); else toast(t('folderDenied'));
});
async function stopFolder() {
  const id = app.p.id;
  unlinkFolder(); app.pending = null;
  await db.del('folders', id);
  drawHeader(); if (app.view === 'settings') render();
  toast(t('folderStopped'));
}

/* ───────────── header and navigation ───────────── */

function drawHeader() {
  const p = app.p, f = app.folder;
  document.documentElement.lang = locale();
  document.title = p ? `${titleOf(p)} · Screve` : 'Screve';
  const act = fn => guard(() => { menu.open = false; return fn(); });
  const menu = h('details', { class: 'menu' }, h('summary', {}, t('file')), h('div', {},
    button(t('newText'), act(newText)), button(t('importText'), act(importText)), button(t('openFolder'), act(openFolder)), button(t('openCopy'), act(openCopy)),
    p && [h('hr'), button(t('exportText'), act(exportText)), button(t('saveCopy'), act(saveCopy)),
      button(t('saveAll'), act(saveAll)),
      f || app.pending ? button(t('stopFolder'), act(stopFolder)) : button(t('saveFolder'), act(saveToFolder)),
      h('hr'), button(t('markVersion'), act(markVersion))],
    app.install && [h('hr'), button(t('install'), act(install))]));
  $('#top').replaceChildren(...[
    HUB && (fromHub || !installed()) ? h('a', { class: 'hub', href: HUB }, '← Fantoma Tools') : '',
    h('span', { class: 'brand' }, 'Screve'), menu,
    app.list.length ? h('select', { 'aria-label': t('pickText'), value: p ? p.id : '', onchange: guard(e => openText(e.target.value)) },
      !p && h('option', { value: '' }, '—'), app.list.map(x => h('option', { value: x.id }, x.id === (p && p.id) ? titleOf(p) : titleOf(x)))) : '',
    app.pending ? button(t('reconnect', { name: app.pending.name }), reconnect, 'primary small') : '',
    f ? h('span', { class: 'folder', title: t(f.owner ? 'folderTitle' : 'folderOther') }, `${f.owner ? '📁' : '⏸'} ${f.handle.name}`) : '',
    h('span', { class: 'spacer' }), app.backupDays >= REMIND ? button(t('noBackup', { n: app.backupDays }), guard(saveAll), 'small remind', t('noBackupTitle')) : '', h('span', { id: 'status', role: 'status' }),
    h('span', { class: 'seg', role: 'group', 'aria-label': t('langSwitch') }, ['pt', 'en'].map(l =>
      h('button', { type: 'button', class: 'small' + (app.lang === l ? ' on' : ''), 'aria-pressed': String(app.lang === l), onclick: () => setLanguage(l) }, l.toUpperCase()))),
  ]);
  showStatus();
}

function setLanguage(l) {
  app.lang = l;
  prefs.set('lang', l);
  render();
}

const LAYER_KEYS = ['characters', 'locations', 'events', 'world'];

function drawNav() {
  const p = app.p;
  const item = (key, count) => h('button', { type: 'button', class: app.view === key ? 'active' : '', 'aria-current': app.view === key ? 'page' : null,
    onclick: () => { app.view = key; app.reading = false; render(); } }, h('span', {}, t(key)), count == null ? '' : h('span', { class: 'count' }, num(count)));
  $('#nav').replaceChildren(...(p ? [h('div', { class: 'group' }, t('visible')), item('manuscript', p.scenes.length),
    h('div', { class: 'group' }, t('hidden')), ...LAYER_KEYS.map(k => item(k, p[k].length)),
    h('div', { class: 'group' }, t('review')), item('readers'), item('reports', p.reports.length), item('notesList', p.notes.filter(S.isOpen).length),
    h('div', { class: 'group' }, t('manage')), item('history'), item('settings')] : []));
}

/* Show something that arrived by itself, without disturbing whoever is typing. */
function refresh() {
  const el = document.activeElement;
  if (el && $('#main').contains(el) && /^(TEXTAREA|INPUT|SELECT)$/.test(el.tagName)) { drawNav(); if (app.onNotes) app.onNotes(); } else render();
}

function render() {
  rememberCaret();
  app.onNotes = null;
  if (globalThis.CSS && CSS.highlights) CSS.highlights.clear();
  document.body.classList.toggle('focus', app.focus && !!app.p && app.view === 'manuscript' && !app.reading);
  drawHeader(); drawBanner(); drawNav();
  const main = $('#main');
  main.replaceChildren();
  if (!app.p) return main.append(welcome());
  VIEWS[app.view](main);
}

const welcome = () => h('div', { class: 'welcome' }, h('h1', {}, t('welcomeTitle')), h('p', {}, t('welcomeText')), h('p', {}, t('welcomeLocal')),
  h('div', { class: 'row' }, button(t('start'), guard(newText), 'primary'), button(t('import'), guard(importText)), button(t('openFolder'), guard(openFolder)), button(t('openCopy'), guard(openCopy))));

/* ───────────── fields ───────────── */

const field = (label, control, hint) => h('label', { class: 'field' }, h('span', { class: 'label' }, label, hint && h('em', {}, ` · ${hint}`)), control);
function bound(obj, key, { rows, hint, placeholder, after, label } = {}) {
  const input = h(rows ? 'textarea' : 'input', { ...(rows ? { rows } : { type: 'text' }), placeholder, value: obj[key] || '', lang: textLang(),
    oninput: e => { beforeEdit(); obj[key] = e.target.value; touch(); if (after) after(); } });
  return field(label, input, hint);
}
function choice(obj, key, label, options, after) {
  return field(label, h('select', { value: obj[key] || '', onchange: e => { beforeEdit(); obj[key] = e.target.value; touch(); if (after) after(); } },
    options.map(([v, name]) => h('option', { value: v }, name))));
}
function checks(obj, key, label, options) {
  const box = !options.length ? h('div', { class: 'muted' }, t('noneToPick')) : h('div', { class: 'checks' }, options.map(([v, name]) => h('label', {},
    h('input', { type: 'checkbox', checked: obj[key].includes(v), onchange: e => { obj[key] = e.target.checked ? [...obj[key], v] : obj[key].filter(x => x !== v); touch(); } }), name)));
  return h('div', { class: 'field', role: 'group', 'aria-label': label }, h('span', { class: 'label' }, label), box);
}
const named = list => list.map(x => [x.id, x.name || t('unnamed')]);
const textLang = () => (app.p && app.p.lang === 'en' ? 'en' : 'pt-PT');

function sceneLabel(s, n = 60) {
  const line = (s.heading.split('\n')[0].replace(/^#+\s*/, '') || s.text.trim().split('\n')[0]).trim();
  return !line ? t('emptyScene') : line.length > n ? line.slice(0, n - 1) + '…' : line;
}

function filesField(obj, { images }) {
  const box = h('div', { class: 'field' });
  const draw = async () => {
    const rows = [];
    for (const f of obj.files) {
      const rec = await db.get('blobs', f.id);
      const drop = button(t('remove'), () => { obj.files = obj.files.filter(x => x.id !== f.id); touch(); draw(); }, 'small');
      const open = () => { const url = URL.createObjectURL(rec.blob); window.open(url, '_blank'); setTimeout(() => URL.revokeObjectURL(url), 60000); };
      if (images && rec) {
        const url = URL.createObjectURL(rec.blob);
        rows.push(h('div', { class: 'thumb' }, h('img', { src: url, alt: f.name, onload: () => URL.revokeObjectURL(url), onclick: () => showImage(rec) }), h('div', { class: 'row' }, h('span', { title: f.name }, f.name), drop)));
      } else rows.push(h('div', { class: 'fileline' }, h('span', {}, f.name), rec && button(t('openFile'), open, 'small'), drop));
    }
    box.replaceChildren(h('span', { class: 'label' }, t(images ? 'images' : 'files')), h('div', { class: images ? 'thumbs' : '' }, rows),
      button(t(images ? 'addImages' : 'addFiles'), guard(async () => {
        const p = app.p;
        for (const file of await pick(images ? 'image/*' : '', true)) {
          const f = { id: S.uid(), name: file.name, type: file.type };
          await db.put('blobs', { ...f, projectId: p.id, blob: new Blob([await file.arrayBuffer()], { type: file.type }) });
          obj.files.push(f);
        }
        touch(); draw();
      }), 'small'));
  };
  draw();
  return box;
}
function showImage(rec) {
  const url = URL.createObjectURL(rec.blob);
  const d = h('dialog', { class: 'image', 'aria-label': rec.name, onclick: () => d.close() }, h('img', { src: url, alt: rec.name }));
  d.addEventListener('close', () => { URL.revokeObjectURL(url); d.remove(); });
  document.body.append(d); d.showModal();
}

/* ───────────── the manuscript ───────────── */

function rememberCaret() {
  const ta = $('.prose textarea');
  if (ta) app.carets.set(ta.dataset.scene, { start: ta.selectionStart, end: ta.selectionEnd, top: $('.page').scrollTop, focused: document.activeElement === ta });
}

/* A text box that grows with its text. The hidden copy sets the height, so nothing is measured and nothing jumps. */
function growing(cls, value, attrs, onChange, after) {
  const copy = h('div', { 'aria-hidden': 'true' });
  const paint = v => { copy.textContent = v + '\u200b'; };
  const area = h('textarea', { ...attrs, rows: 1, value, oninput: e => { onChange(e.target.value); paint(e.target.value); if (after) after(); } });
  paint(value);
  return { box: h('div', { class: 'grow ' + cls }, copy, area), area, copy };
}

const counted = new WeakMap();                  // scene → words, recounted only when its text changes
function wordsIn(s) {
  const c = counted.get(s);
  if (c && c.text === s.text && c.heading === s.heading) return c.n;
  const n = S.sceneWords(s);
  counted.set(s, { text: s.text, heading: s.heading, n });
  return n;
}

function manuscriptView(main) {
  const p = app.p;
  const sel = p.scenes.find(s => s.id === app.sel.scene) || p.scenes[0], i = p.scenes.indexOf(sel);
  app.sel.scene = sel.id;
  prefs.set('scene:' + p.id, sel.id);
  const go = s => { app.sel.scene = s.id; app.reading = false; app.goto = s.id; render(); };

  const openIn = new Map();
  for (const n of p.notes) if (S.isOpen(n)) openIn.set(n.sceneId, (openIn.get(n.sceneId) || 0) + 1);
  const total = h('span', { class: 'muted' }), body = h('div', { class: 'list-body' });
  const line = s => [`${p.scenes.indexOf(s) + 1}. ${sceneLabel(s)}`,
    [words(wordsIn(s)), openIn.get(s.id) && t('nNotes', { n: openIn.get(s.id) }), s.status && t('st_' + s.status).toLowerCase(), s.povId && (p.characters.find(c => c.id === s.povId) || {}).name].filter(Boolean).join(' · ')];
  const rows = new Map(p.scenes.map(s => {
    const b = h('b'), small = h('small');
    body.append(h('div', { class: 'item' + (s === sel && !app.reading ? ' active' : '') }, h('button', { type: 'button', 'aria-current': s === sel ? 'true' : null, onclick: () => go(s) }, b, small)));
    return [s, [b, small]];
  }));
  const drawRow = s => { const [a, b] = line(s), [x, y] = rows.get(s); x.textContent = a; y.textContent = b; };
  const drawTotal = () => { total.textContent = words(p.scenes.reduce((n, s) => n + wordsIn(s), 0)); };
  p.scenes.forEach(drawRow); drawTotal();
  const redraw = () => { drawRow(sel); drawTotal(); };
  const list = h('div', { class: 'list' }, h('div', { class: 'list-head' }, h('strong', {}, t('scenes')), total), body,
    h('div', { class: 'list-actions' }, button(t('addScene'), () => { beforeEdit(); const s = S.sceneOps.addAfter(p, p.scenes.length - 1); touch(); go(s); }, 'primary')));

  if (app.reading) {
    main.append(list, h('div', { class: 'editor' },
      h('div', { class: 'toolbar' }, h('span', { class: 'muted' }, t('readOnly')), h('span', { class: 'spacer' }), button(t('backToEdit'), () => go(sel), 'small primary')),
      h('div', { class: 'page' }, h('div', { class: 'sheet fulltext', lang: textLang() }, p.scenes.map((s, n) => h('section', { onclick: () => { if (!String(getSelection())) go(s); } },
        h('small', {}, `${t('scene')} ${n + 1}`), s.heading && h('strong', {}, s.heading + '\n'), s.text))))));
    return;
  }

  const reviewing = app.margin === 'review' && !app.focus;
  let margin = null;
  const prose = growing('prose', sel.text, { 'data-scene': sel.id, lang: textLang(), spellcheck: 'true', placeholder: t('proseHint'), 'aria-label': `${t('scene')} ${i + 1}` },
    v => { beforeEdit(); sel.text = v; touch(); redraw(); }, () => margin && margin.update(true));
  const heading = growing('heading', sel.heading, { lang: textLang(), spellcheck: 'true', placeholder: t('headingHint'), 'aria-label': t('headingHint') },
    v => { beforeEdit(); sel.heading = v; touch(); redraw(); });

  const small = (label, fn, cls = '', title) => button(label, fn, 'small ' + cls, title);
  const move = d => change('move', null, q => S.sceneOps.move(q, i, d));
  const up = small('▲', () => move(-1), '', t('moveUp')), down = small('▼', () => move(1), '', t('moveDown'));
  up.disabled = i === 0; down.disabled = i === p.scenes.length - 1;
  const toolbar = h('div', { class: 'toolbar' },
    !app.focus && [up, down, small(t('addAfter'), () => { beforeEdit(); const s = S.sceneOps.addAfter(p, i); touch(); go(s); }),
      small(t('split'), () => {
        const at = prose.area.selectionStart;
        if (!sel.text.slice(0, at).trim() || !sel.text.slice(at).trim()) return toast(t('splitWhere'));
        change('split', 'didSplit', q => S.sceneOps.split(q, i, at));
      }),
      small(t('merge'), () => (i < p.scenes.length - 1 ? change('merge', 'didMerge', q => S.sceneOps.merge(q, i)) : toast(t('noNext')))),
      small(t('deleteScene'), () => change('delete', 'didDelete', q => { S.sceneOps.remove(q, i); return q.scenes[Math.min(i, q.scenes.length - 1)]; }), 'danger')],
    h('span', { class: 'spacer' }), app.focus && h('span', { class: 'muted' }, t('sceneOf', { n: i + 1, total: p.scenes.length })),
    !app.focus && h('span', { class: 'seg', role: 'group', 'aria-label': t('marginShows') }, [['notes', t('sceneNotes')], ['review', t('review')]].map(([k, label]) =>
      h('button', { type: 'button', class: 'small' + (app.margin === k ? ' on' : ''), 'aria-pressed': String(app.margin === k), onclick: () => { app.margin = k; prefs.set('margin', k); render(); } }, label))),
    small(t(app.focus ? 'showAll' : 'onlyText'), () => { app.focus = !app.focus; render(); }),
    !app.focus && small(t('readAll'), () => { app.reading = true; render(); }));

  const sheet = h('div', { class: 'sheet' },
    i > 0 && h('label', { class: 'break' }, h('input', { type: 'checkbox', checked: !!sel.brk.trim(), onchange: e => {
      beforeEdit(); sel.brk = e.target.checked ? '#\n' : ''; S.ensureBreaks(p); e.target.checked = !!sel.brk.trim(); touch();
    } }), t('breakBefore')), heading.box, prose.box);
  const page = h('div', { class: 'page' + (reviewing ? ' reviewing' : '') }, sheet);

  if (reviewing) {
    margin = notesMargin(p, sel, { prose, page, openIn, redraw });
    page.append(margin.box);
    main.append(list, h('div', { class: 'editor' }, toolbar, margin.bar, page));
    margin.update();
  }

  const linked = p.events.filter(e => e.sceneIds.includes(sel.id));
  const side = h('aside', { class: 'side' }, h('h3', {}, t('notesTitle')), h('p', { class: 'hint' }, t('notesHint')),
    choice(sel, 'status', t('status'), S.STATUSES.map(v => [v, t('st_' + v)]), redraw),
    bound(sel, 'synopsis', { label: t('synopsis'), rows: 3, placeholder: t('synopsisHint') }),
    choice(sel, 'povId', t('pov'), [['', '—'], ...named(p.characters)], redraw),
    choice(sel, 'locationId', t('location'), [['', '—'], ...named(p.locations)]),
    bound(sel, 'storyTime', { label: t('storyTime'), placeholder: t('storyTimeHint') }),
    bound(sel, 'notes', { label: t('notes'), rows: 8, placeholder: t('notesFieldHint') }),
    h('div', { class: 'field' }, h('span', { class: 'label' }, t('eventsHere')), linked.length
      ? linked.map(e => button(e.title || e.when || t('unnamed'), () => { app.view = 'events'; app.sel.events = e.id; render(); }, 'chip')) : h('div', { class: 'muted' }, t('noEventsHere'))));

  if (!reviewing) main.append(list, h('div', { class: 'editor' }, toolbar, page), side);
  $('.item.active', body)?.scrollIntoView({ block: 'nearest' });
  const c = app.carets.get(sel.id);
  if (c) { prose.area.setSelectionRange(c.start, c.end); page.scrollTop = c.top; }
  if (app.goto === sel.id || (c && c.focused)) prose.area.focus({ preventScroll: true });
  app.goto = null;
  if (margin) margin.arrive();
}

/* ───────────── hidden layers ───────────── */

const LAYER_VIEWS = {
  characters: { label: x => x.name, sub: x => x.role, form: (x, re) => [
    bound(x, 'name', { label: t('name'), after: re }), bound(x, 'aliases', { label: t('aliases') }), bound(x, 'role', { label: t('role'), placeholder: t('roleHint'), after: re }),
    bound(x, 'description', { label: t('description'), rows: 7 }), bound(x, 'notes', { label: t('secrets'), rows: 6, placeholder: t('secretsHint') })] },
  locations: { label: x => x.name, sub: x => x.description, form: (x, re) => [
    bound(x, 'name', { label: t('name'), after: re }), bound(x, 'description', { label: t('description'), rows: 7, after: re }),
    bound(x, 'notes', { label: t('notes'), rows: 4 }), filesField(x, { images: true })] },
  events: { label: x => x.title || x.when, sub: x => {
    const at = x.sceneIds.map(id => app.p.scenes.findIndex(s => s.id === id) + 1).filter(Boolean).sort((a, b) => a - b);
    return [x.when, x.onPage ? '' : t('offPage'), at.length ? t('inScenes', { list: at.join(', ') }) : x.onPage ? t('noScene') : ''].filter(Boolean).join(' · ');
  }, form: (x, re) => [
    bound(x, 'title', { label: t('event'), after: re }), bound(x, 'when', { label: t('when'), hint: t('whenHint'), after: re }),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: x.onPage, onchange: e => { x.onPage = e.target.checked; touch(); re(); } }), t('onPage')),
    checksWith(re, x, 'sceneIds', t('shownIn'), app.p.scenes.map((s, n) => [s.id, `${n + 1}. ${sceneLabel(s, 34)}`])),
    checksWith(re, x, 'characterIds', t('who'), named(app.p.characters)),
    choice(x, 'locationId', t('location'), [['', '—'], ...named(app.p.locations)]), bound(x, 'description', { label: t('what'), rows: 6 })] },
  world: { label: x => x.title, sub: x => x.source || words(S.countWords(x.text)), form: (x, re) => [
    bound(x, 'title', { label: t('title'), after: re }), bound(x, 'text', { label: t('note'), rows: 14, after: re }),
    bound(x, 'source', { label: t('source'), placeholder: t('sourceHint'), after: re }), bound(x, 'link', { label: t('link') }), filesField(x, { images: false })] },
};
function checksWith(re, obj, key, label, options) {
  const box = checks(obj, key, label, options);
  box.addEventListener('change', re);
  return box;
}

const layerView = key => main => {
  const p = app.p, cfg = LAYER_VIEWS[key], items = p[key];
  const cur = items.find(x => x.id === app.sel[key]) || items[0];
  const body = h('div', { class: 'list-body' });
  const drawList = () => body.replaceChildren(...(items.length ? items.map((x, i) => h('div', { class: 'item' + (x === cur ? ' active' : '') },
    h('button', { type: 'button', 'aria-current': x === cur ? 'true' : null, onclick: () => { app.sel[key] = x.id; render(); } }, h('b', {}, cfg.label(x) || t('unnamed')), h('small', {}, cfg.sub(x) || '\u00a0')),
    h('div', { class: 'mv' }, [[-1, '▲', 'moveUp'], [1, '▼', 'moveDown']].map(([d, sign, name]) => button(sign, () => {
      const j = i + d;
      if (j < 0 || j >= items.length) return;
      [items[i], items[j]] = [items[j], items[i]]; touch(); drawList();
    }, '', t(name)))))) : [h('p', { class: 'hint list-head' }, t('none_' + key))]));
  drawList();
  const add = () => { const x = S.LAYERS[key](); items.push(x); app.sel[key] = x.id; touch(); render(); $('.detail input')?.focus(); };
  const detail = h('div', { class: 'detail' });
  if (cur) {
    const title = h('h2', {}, cfg.label(cur) || t('unnamed'));
    detail.append(h('div', { class: 'narrow' }, title, cfg.form(cur, () => { title.textContent = cfg.label(cur) || t('unnamed'); drawList(); }),
      h('div', { class: 'row' }, button(t('delete'), () => {
        const at = items.indexOf(cur);
        items.splice(at, 1); touch(); render();
        toast(t('deleted', { name: cfg.label(cur) || t('unnamed') }), { action: { label: t('undo'), run: () => { if (app.p !== p) return; items.splice(at, 0, cur); app.sel[key] = cur.id; touch(); render(); } } });
      }, 'danger'))));
  }
  main.append(h('div', { class: 'list' }, h('div', { class: 'list-head' }, h('strong', {}, t(key)), h('span', { class: 'muted' }, items.length)), h('p', { class: 'hint' }, t('i_' + key)), body,
    h('div', { class: 'list-actions' }, button(t('add_' + key), add, 'primary'))), detail);
};

/* ───────────── readers: asking ───────────── */

const explainLang = () => app.p.explain || app.lang;
const nameOfReader = r => S.readerName(r, app.lang) || t('unnamed');
const receives = r => ['story', ...S.PACK_LAYERS.filter(k => r.layers.includes(k))].map(k => t('gets_' + k)).join(', ');
const dateOf = iso => new Date(iso).toLocaleDateString(locale(), { dateStyle: 'medium' });
const upToText = x => { const i = x.upTo ? app.p.scenes.findIndex(s => s.id === x.upTo) : -1; return i >= 0 ? t('stoppedAt', { n: i + 1 }) : ''; };

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {
    const area = h('textarea', { value: text });
    document.body.append(area); area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}

const packFor = (reader, id = '…') => S.buildPack(app.p, reader, { id, lang: explainLang(), upTo: app.upTo, question: reader.question });

/* Record the request with exactly what was sent, so that the answer can be checked against it. */
async function makeRequest(reader, how) {
  const p = app.p, now = new Date(), two = n => String(n).padStart(2, '0');
  const name = S.readerName(reader, explainLang()) || t('unnamed');
  const id = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${S.slug(name).slice(0, 30) || 'reader'}-${S.uid().slice(0, 4)}`;
  const text = packFor(reader, id);
  if (how === 'copy' && !(await copyText(text))) return toast(t('cannotCopy'));
  const file = { id: S.uid(), name: `${id}.md`, type: 'text/markdown', request: true };
  await db.put('blobs', { ...file, projectId: p.id, blob: new Blob([text], { type: file.type }) });
  await keepVersion('request', S.textState(p));
  p.requests.push({ id, readerId: reader.id, readerKey: reader.key, readerName: name, date: now.toISOString(), how, upTo: app.upTo, question: reader.question,
    layers: [...reader.layers], sceneIds: p.scenes.map(s => s.id), textHash: S.textHash(p), reportId: '', file });
  touch();
  return id;
}
const packOf = async request => { const b = request && await db.get('blobs', request.file.id); return b ? b.blob.text() : ''; };

const askReader = (reader, how) => guard(async () => {
  if (!(await makeRequest(reader, how))) return;
  render();
  if (how === 'copy') toast(t('requestCopied'), { ms: 7000 }); else await tellAgent(1);
});

/* What to say to the agent. Screve starts nothing by itself. */
async function tellAgent(n) {
  await save(); await syncFolder();
  const say = t('agentPrompt');
  const go = await ask(t(n === 1 ? 'requestSent1' : 'requestSent', { n }), [h('p', {}, t('agentHow', { name: app.folder ? app.folder.handle.name : '' })), h('pre', { class: 'say' }, say)],
    [{ label: t('close'), value: false }, { label: t('copyPrompt'), value: true, cls: 'primary' }]);
  if (go) toast(t((await copyText(say)) ? 'copied' : 'cannotCopy'));
}

async function askSeveral() {
  const p = app.p, chosen = new Set(p.readers.filter(r => ['first', 'language', 'continuity', 'science', 'magazine'].includes(r.key)).map(r => r.id));
  const body = [h('p', { class: 'hint' }, t('severalHint')), p.readers.map(r => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: chosen.has(r.id),
    onchange: e => { if (e.target.checked) chosen.add(r.id); else chosen.delete(r.id); } }), nameOfReader(r)))];
  if (!(await ask(t('askSeveral'), body, [{ label: t('cancel'), value: false }, { label: t('askFolder'), value: true, cls: 'primary' }])) || !chosen.size) return;
  for (const r of p.readers.filter(x => chosen.has(x.id))) await makeRequest(r, 'folder');
  render();
  await tellAgent(chosen.size);
}

const showPack = (title, text) => ask(title, [h('p', { class: 'hint' }, t('packHint', { words: words(S.countWords(text)) })), h('pre', { class: 'pack' }, text)],
  [{ label: t('close'), value: false, cls: 'primary' }], 'wide');

/* ───────────── readers: answers ───────────── */

/* Turn an answer into a report and its notes. The caller saves. */
async function fileAnswer(p, raw, { request, name = '', hint = '' } = {}) {
  const a = S.readAnswer(raw), req = request || p.requests.find(x => x.id === a.requestId) || p.requests.find(x => x.id === hint.toLowerCase());
  const pack = await packOf(req);
  const report = { id: S.uid(), requestId: req ? req.id : '', readerId: req ? req.readerId : '', readerKey: req ? req.readerKey : '', readerName: req ? req.readerName : name || a.name || hint || t('someone'),
    date: new Date().toISOString(), layers: req ? req.layers : null, upTo: req ? req.upTo : '', textHash: req ? req.textHash : S.textHash(p), text: a.text, reaction: '', read: false, broken: a.broken, source: S.hash(raw) };
  const notes = S.makeNotes(p, a.notes, { report, sceneIds: req ? req.sceneIds : p.scenes.map(s => s.id), pack });
  p.reports.push(report);
  p.notes.push(...notes);
  if (req) { req.reportId = report.id; req.file.done = true; }
  return { report, notes };
}
const answered = ({ report, notes }) => {
  const lost = notes.filter(n => n.missing).length;
  return [t('gotReport', { name: report.readerName }), notes.length && t('gotNotes', { n: notes.length }), lost && t('gotLost', { n: lost }), report.broken && t('gotBroken')].filter(Boolean).join(' ');
};
function openReport(id) { app.view = 'reports'; app.sel.reports = id; app.reading = false; render(); }

/* Paste an answer: to a request, or a report that came from anywhere else, even a friend. */
const pasteAnswer = request => guard(async () => {
  const p = app.p, area = h('textarea', { rows: 12, placeholder: t('pasteHere'), 'aria-label': t('pasteHere') }), name = h('input', { type: 'text' });
  const go = await ask(request ? t('answerOf', { name: request.readerName }) : t('addReport'), [!request && field(t('whoWrote'), name), area],
    [{ label: t('cancel'), value: false }, { label: t('keep'), value: true, cls: 'primary' }], 'wide');
  if (!go || app.p !== p) return;
  if (!area.value.trim()) return toast(t('nothingPasted'));
  if (S.isPack(area.value)) return toast(t('pastedRequest'), { ms: 7000 });
  const got = await fileAnswer(p, area.value, { request, name: name.value.trim() });
  touch(); openReport(got.report.id); toast(answered(got), { ms: 7000 });
});

function requestLine(x) {
  return h('div', { class: 'fileline' }, h('span', {}, [x.readerName, dateOf(x.date), upToText(x), x.how === 'folder' ? t('viaFolder') : ''].filter(Boolean).join(' · ')),
    button(t('pasteReply'), pasteAnswer(x), 'small primary'),
    button(t('copyAgain'), guard(async () => { const text = await packOf(x); toast(t(text && (await copyText(text)) ? 'requestCopied' : 'cannotCopy')); }), 'small'),
    button(t('cancelRequest'), () => { const p = app.p; p.requests = p.requests.filter(y => y !== x); touch(); render(); }, 'small'));
}

/* ───────────── readers view ───────────── */

function readersView(main) {
  const p = app.p, r = p.readers.find(x => x.id === app.sel.readers) || p.readers[0];
  const body = h('div', { class: 'list-body' }), detail = h('div', { class: 'detail' });
  const drawList = () => body.replaceChildren(...p.readers.map(x => {
    const waiting = p.requests.filter(q => q.readerId === x.id && !q.reportId).length;
    return h('div', { class: 'item' + (x === r ? ' active' : '') }, h('button', { type: 'button', 'aria-current': x === r ? 'true' : null, onclick: () => { app.sel.readers = x.id; render(); } },
      h('b', {}, nameOfReader(x)), h('small', {}, waiting ? t('waiting', { n: waiting }) : receives(x))));
  }));
  drawList();
  main.append(h('div', { class: 'list' }, h('div', { class: 'list-head' }, h('strong', {}, t('readers'))), h('p', { class: 'hint' }, t('readersIntro')), body,
    h('div', { class: 'list-actions row' }, app.folder && button(t('askSeveral'), guard(askSeveral), 'primary'),
      button(t('addReader'), () => { const x = S.newReader(); p.readers.push(x); app.sel.readers = x.id; touch(); render(); $('.about-reader').open = true; }))), detail);
  if (!r) return;

  const size = h('span', { class: 'muted' }), warn = h('p', { class: 'hint' });
  const title = h('h2', {}, nameOfReader(r)), gets = h('p', { class: 'muted' });
  const changed = () => {
    title.textContent = nameOfReader(r);
    gets.textContent = t('getsLine', { what: receives(r) });
    size.textContent = words(S.countWords(packFor(r)));
    warn.textContent = app.upTo && r.layers.some(k => k !== 'sceneNotes') ? t('spoilers') : r.layers.includes('reports') && !p.reports.length ? t('noReportsYet') : '';
    warn.hidden = !warn.textContent;
    drawList();
  };
  const explain = explainLang();
  const brief = h('textarea', { rows: 14, value: S.readerBrief(r, explain, p.lang), oninput: e => { r.brief = e.target.value; touch(); changed(); } });
  const layers = checks(r, 'layers', t('readerGets'), S.PACK_LAYERS.map(k => [k, t('gets_' + k)]));
  layers.addEventListener('change', changed);
  const kinds = h('datalist', { id: 'kinds' }, t('kinds').split('|').map(k => h('option', { value: k })));
  const kind = h('input', { type: 'text', value: p.kind, list: 'kinds', placeholder: t('kindHint'), oninput: e => { p.kind = e.target.value; touch(); all.textContent = allLine(); changed(); } });
  const allLine = () => t('forAll', { what: [p.kind.trim() || t('noKind'), t('explainIn_' + explain)].join(', ') });
  const all = h('summary', {}, allLine());
  const waiting = p.requests.filter(x => x.readerId === r.id && !x.reportId), past = p.reports.filter(x => x.readerId === r.id);

  detail.append(h('div', { class: 'narrow' }, title, r.key && h('p', {}, S.readerAbout(r, app.lang)), gets,
    h('div', { class: 'card' },
      field(t('readsUpTo'), h('select', { value: app.upTo, onchange: e => { app.upTo = e.target.value; changed(); } }, h('option', { value: '' }, t('wholeText')),
        p.scenes.slice(0, -1).map((s, i) => h('option', { value: s.id }, t('upToScene', { n: i + 1, name: sceneLabel(s, 40) }))))),
      bound(r, 'question', { label: t('yourQuestion'), rows: 2, placeholder: t('questionHint'), after: changed }), warn,
      h('div', { class: 'row' }, app.folder && button(t('askFolder'), askReader(r, 'folder'), 'primary', t('askFolderTitle')), button(t('askCopy'), askReader(r, 'copy'), app.folder ? '' : 'primary', t('askCopyTitle')),
        button(t('seePack'), () => showPack(nameOfReader(r), packFor(r))), size)),
    !app.folder && h('p', { class: 'hint' }, t('folderForAgents')),
    waiting.length > 0 && [h('h3', {}, t('waitingTitle')), waiting.map(requestLine)],
    past.length > 0 && [h('h3', {}, t('reports')), past.map(x => button([dateOf(x.date), upToText(x)].filter(Boolean).join(' · '), () => openReport(x.id), 'chip'))],
    h('details', { class: 'version about-reader' }, h('summary', {}, t('editReader')), h('div', {},
      field(t('name'), h('input', { type: 'text', value: S.readerName(r, app.lang), oninput: e => { r.name = e.target.value; touch(); changed(); } })), layers,
      field(t('brief'), brief), h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: r.notes, onchange: e => { r.notes = e.target.checked; touch(); changed(); } }), t('asksNotes')),
      h('div', { class: 'row' }, r.key && button(t('resetReader'), () => { const d = S.defaultReaders().find(x => x.key === r.key); Object.assign(r, d, { id: r.id, question: r.question }); touch(); render(); }),
        button(t('duplicate'), () => { const x = { ...S.clone(r), id: S.uid(), key: '', name: t('copySuffix', { title: nameOfReader(r) }), brief: S.readerBrief(r, explain, p.lang) }; p.readers.push(x); app.sel.readers = x.id; touch(); render(); }),
        button(t('delete'), () => { const at = p.readers.indexOf(r); p.readers.splice(at, 1); touch(); render();
          toast(t('deleted', { name: nameOfReader(r) }), { action: { label: t('undo'), run: () => { if (app.p === p) { p.readers.splice(at, 0, r); touch(); render(); } } } }); }, 'danger')))),
    h('details', { class: 'version' }, all, h('div', {}, field(t('kind'), kind), kinds,
      field(t('explain'), h('select', { value: explain, onchange: e => { p.explain = e.target.value; touch(); render(); } }, h('option', { value: 'pt' }, t('portuguese')), h('option', { value: 'en' }, t('english')))),
      field(t('rules'), h('textarea', { rows: 7, value: p.rules || S.defaultRules(explain), oninput: e => { p.rules = e.target.value; touch(); } })),
      p.rules && button(t('resetRules'), () => { p.rules = ''; touch(); render(); })))));
  changed();
}

/* ───────────── reports view ───────────── */

const TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'strong', 'em', 'hr', 'table', 'tr', 'th', 'td']);
const nodes = blocks => blocks.map(b => (typeof b === 'string' ? b : h(TAGS.has(b.t) ? b.t : 'p', b.t === 'ol' && b.start > 1 ? { start: b.start } : null, nodes(b.c))));
const reportHead = x => [dateOf(x.date), x.layers && t('getsLine', { what: receives(x) }), upToText(x)].filter(Boolean).join(' · ');
const reportPage = x => h('article', { class: 'reading' }, h('header', {}, h('h1', {}, x.readerName), h('p', {}, `${titleOf(app.p)} · ${reportHead(x)}`)), nodes(S.markdown(x.text)));

function printReports(list) {
  $('#print').replaceChildren(...list.map(reportPage));
  addEventListener('afterprint', () => $('#print').replaceChildren(), { once: true });
  print();
}
function saveReports(list) {
  const text = list.map(x => `# ${x.readerName}\n\n*${titleOf(app.p)} · ${reportHead(x)}*\n\n${x.text}\n`).join('\n---\n\n');
  download(`${fileName(app.p)}-${list.length === 1 ? S.slug(list[0].readerName) : t('reports').toLowerCase()}.md`, text, 'text/markdown;charset=utf-8');
}
async function severalReports(list) {
  const chosen = new Set(list.map(x => x.id));
  const how = await ask(t('severalReports'), list.map(x => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: true, onchange: e => { if (e.target.checked) chosen.add(x.id); else chosen.delete(x.id); } }), `${x.readerName} · ${dateOf(x.date)}`)),
    [{ label: t('cancel'), value: null }, { label: t('saveMd'), value: 'save' }, { label: t('printPdf'), value: 'print', cls: 'primary' }]);
  const pick = list.filter(x => chosen.has(x.id));
  if (how && pick.length) (how === 'print' ? printReports : saveReports)(pick);
}

function reportsView(main) {
  const p = app.p, list = [...p.reports].sort((a, b) => b.date.localeCompare(a.date)), x = list.find(y => y.id === app.sel.reports) || list[0];
  const waiting = p.requests.filter(y => !y.reportId), pending = waiting.find(y => y.id === app.sel.reports);
  const detail = h('div', { class: 'detail' });
  if (x && !pending && !x.read) { x.read = true; touch(); }
  main.append(h('div', { class: 'list' }, h('div', { class: 'list-head' }, h('strong', {}, t('reports')), h('span', { class: 'muted' }, num(list.length))),
    h('div', { class: 'list-body' }, waiting.map(y => h('div', { class: 'item' + (y === pending ? ' active' : '') }, h('button', { type: 'button', 'aria-current': y === pending ? 'true' : null, onclick: () => { app.sel.reports = y.id; render(); } },
      h('b', { class: 'muted' }, y.readerName), h('small', {}, t('waitingTitle').toLowerCase())))),
    list.map(y => h('div', { class: 'item' + (y === x && !pending ? ' active' : '') }, h('button', { type: 'button', 'aria-current': y === x && !pending ? 'true' : null, onclick: () => { app.sel.reports = y.id; render(); } },
      h('b', {}, y.readerName), h('small', {}, [!y.read && t('unread'), dateOf(y.date), upToText(y)].filter(Boolean).join(' · ')))))),
    h('div', { class: 'list-actions row' }, list.length > 1 && button(t('severalReports'), guard(() => severalReports(list))), button(t('addReport'), pasteAnswer(null)))), detail);
  if (pending || (!x && waiting.length)) return detail.append(h('div', { class: 'narrow' }, h('h3', { class: 'first' }, t('waitingTitle')), (pending ? [pending] : waiting).map(requestLine)));
  if (!x) return detail.append(h('div', { class: 'narrow' }, h('p', { class: 'muted' }, t('noReports')), button(t('goReaders'), () => { app.view = 'readers'; render(); }, 'primary')));

  const notes = p.notes.filter(n => n.reportId === x.id), page = reportPage(x);
  const makeNote = guard(async () => {
    const s = getSelection();
    const picked = s.rangeCount && page.contains(s.getRangeAt(0).commonAncestorContainer) ? String(s).replace(/\s+/g, ' ').trim() : '';
    if (!picked) return toast(t('selectFirst'));
    // If the sentence, or its paragraph, quotes the text, the note goes to that place.
    const around = s.getRangeAt(0).commonAncestorContainer, near = (around.nodeType === 1 ? around : around.parentElement).closest('li, p, blockquote');
    let place = null, quote = '';
    for (const text of [picked, near ? near.textContent : '']) for (const m of text.matchAll(/[“"«]([^“”"«»]{8,300})[”"»]/g)) if (!place && (place = S.placeNote(p, { quote: m[1] }))) quote = m[1];
    const what = h('textarea', { rows: 4, value: picked }), where = h('select', { value: place ? place.scene.id : '' }, h('option', { value: '' }, t('wholeText')), p.scenes.map((y, i) => h('option', { value: y.id }, `${i + 1}. ${sceneLabel(y, 40)}`)));
    const go = await ask(t('newNote'), [field(t('note'), what), field(t('scene'), where), quote && h('p', { class: 'hint' }, t('willAttach', { quote }))], [{ label: t('cancel'), value: false }, { label: t('create'), value: true, cls: 'primary' }]);
    if (!go || !what.value.trim()) return;
    const at = place && where.value === place.scene.id;
    p.notes.push(S.newNote({ reportId: x.id, readerName: x.readerName, sceneId: where.value, quote: at ? quote : '', at: at ? place.at : 0, problem: what.value.trim() }));
    touch(); drawNav(); toast(t('noteMade'));
  });
  detail.append(...[h('div', { class: 'reportbar row' }, button(t('printPdf'), () => printReports([x]), 'small'), button(t('saveMd'), () => saveReports([x]), 'small'), button(t('noteFromSelection'), makeNote, 'small'),
    notes.length > 0 && button(t('seeNotes', { n: notes.length }), () => { app.noteFilter = { show: 'all', reader: x.readerName, type: '', pattern: '' }; app.view = 'notesList'; render(); }, 'small'),
    h('span', { class: 'spacer' }), button(t('delete'), () => {
      const reports = p.reports, all = p.notes, req = p.requests.find(y => y.reportId === x.id);
      p.reports = reports.filter(y => y !== x); p.notes = all.filter(n => n.reportId !== x.id); touch(); render();
      toast(t('deleted', { name: x.readerName }), { action: { label: t('undo'), run: () => { if (app.p !== p) return; p.reports = reports; p.notes = all; if (req) req.reportId = x.id; touch(); render(); } } });
    }, 'small danger')),
  x.textHash && x.textHash !== S.textHash(p) && h('p', { class: 'hint center' }, t('readOlder')), x.broken && h('p', { class: 'hint center' }, t('gotBroken')), page,
  h('div', { class: 'reading foot' }, bound(x, 'reaction', { label: t('reaction'), hint: t('reactionHint'), rows: 4 }))].filter(Boolean));
  detail.classList.add('paper');
}

/* ───────────── notes ───────────── */

const colour = n => (n.type === 'language' ? 'language' : n.type === 'clarity' || n.type === 'style' ? 'clarity' : 'story');
const matches = (n, f = app.noteFilter) => (f.show === 'all' || (f.show === 'open' ? S.isOpen(n) : n.status === f.show)) && (!f.reader || n.readerName === f.reader) && (!f.type || n.type === f.type) && (!f.pattern || n.pattern === f.pattern);

function noteFilters(redraw) {
  const p = app.p, f = app.noteFilter, uniq = k => [...new Set(p.notes.map(n => n[k]).filter(Boolean))].sort();
  const sel = (key, label, options) => h('select', { 'aria-label': label, value: f[key], onchange: e => { f[key] = e.target.value; redraw(); } }, options.map(([v, l]) => h('option', { value: v }, l)));
  return [sel('show', t('status'), [['open', t('toDo')], ...S.DECISIONS.map(d => [d, t('d_' + d)]), ['all', t('all')]]),
    sel('reader', t('readers'), [['', t('allReaders')], ...uniq('readerName').map(x => [x, x])]), sel('type', t('type'), [['', t('allTypes')], ...uniq('type').map(x => [x, t('type_' + x)])])];
}

function decide(n, status, after) {
  const p = app.p, before = n.status;
  n.status = before === status ? 'open' : status;
  touch(); after();
  if (!matches(n)) toast(t('decided', { what: t('d_' + status) }), { action: { label: t('undo'), run: () => { if (app.p === p) { n.status = before; touch(); render(); } } } });
}

/* One note. `full` shows everything; otherwise only the problem. */
function noteCard(n, { full, lost, quote, fix, onopen, after }) {
  return h('div', { class: `note ${colour(n)}${full ? ' full' : ''}`, 'data-note': n.id },
    h('button', { type: 'button', class: 'note-head', 'aria-expanded': String(!!full), onclick: onopen }, h('span', { class: 'dot' }), h('span', {}, n.problem || n.why)),
    lost && h('p', { class: 'tag changed' }, lost),
    full && [quote && n.quote && h('p', { class: 'note-quote', lang: textLang() }, `“${n.quote}”`), n.problem && n.why && h('p', {}, n.why),
      n.with && h('p', { lang: textLang() }, n.replace && [h('s', {}, n.replace), ' '], '→ ', h('strong', {}, n.with), ' ', fix && button(t('apply'), fix, 'small')), n.rewrite && h('p', { class: 'muted' }, t('noRewrite')),
      h('div', { class: 'decisions' }, S.DECISIONS.map(d => h('button', { type: 'button', class: 'small' + (n.status === d ? ' on' : ''), 'aria-pressed': String(n.status === d), onclick: () => decide(n, d, after) }, t('d_' + d)))),
      h('textarea', { rows: 1, value: n.comment, placeholder: t('commentHint'), 'aria-label': t('commentHint'), oninput: e => { n.comment = e.target.value; touch(); } }),
      h('p', { class: 'muted' }, [n.readerName, t('type_' + n.type), t('sev_' + n.severity), n.pattern].filter(Boolean).join(' · '))],
    !full && n.status !== 'open' && h('p', { class: 'muted' }, t('d_' + n.status)));
}

function openNote(n) {
  app.view = 'manuscript'; app.margin = 'review'; app.focus = false; app.reading = false;
  if (!matches(n)) app.noteFilter = { show: 'all', reader: '', type: '', pattern: '' };
  prefs.set('margin', 'review');
  app.sel.scene = n.sceneId; app.sel.note = n.id; app.noteGoto = true;
  render();
}

function notesView(main) {
  const p = app.p, box = h('div', { class: 'narrow' });
  main.append(h('div', { class: 'detail' }, box));
  const draw = () => {
    const list = p.notes.filter(n => matches(n)), groups = new Map([...p.scenes.map(s => [s.id, []]), ['', []]]), where = new Map();
    for (const n of list) { const at = S.placeNote(p, n); where.set(n, at); groups.get(at ? at.scene.id : p.scenes.some(s => s.id === n.sceneId) && !n.missing ? n.sceneId : '').push(n); }
    const patterns = new Map();
    for (const n of p.notes) if (n.pattern) patterns.set(n.pattern, (patterns.get(n.pattern) || 0) + 1);
    const top = [...patterns].filter(([, c]) => c > 1).sort((a, b) => b[1] - a[1]).slice(0, 10);
    const lost = n => (where.get(n) || !n.quote ? '' : t(n.missing === 'never' ? 'neverThere' : 'passageChanged'));
    box.replaceChildren(h('h2', {}, t('notesList')), h('p', { class: 'muted' }, t('notesIntro')),
      ...(!p.notes.length ? [] : [h('div', { class: 'row filters' }, noteFilters(draw), h('span', { class: 'muted' }, t('nNotes', { n: num(list.length) }))),
        top.length ? h('div', {}, h('span', { class: 'muted' }, t('habits') + ' '), top.map(([k, c]) => h('button', { type: 'button', class: 'chip' + (app.noteFilter.pattern === k ? ' on' : ''), 'aria-pressed': String(app.noteFilter.pattern === k),
          onclick: () => { app.noteFilter.pattern = app.noteFilter.pattern === k ? '' : k; draw(); } }, `${k} · ${c}`))) : '']),
      ...[...groups].filter(([, l]) => l.length).flatMap(([id, l]) => {
        const i = p.scenes.findIndex(s => s.id === id);
        l.sort((a, b) => (where.get(a) || a).at - (where.get(b) || b).at);
        return [h('h3', {}, i < 0 ? t('noPlace') : `${t('scene')} ${i + 1} · ${sceneLabel(p.scenes[i])}`), ...l.map(n => (i < 0
          ? noteCard(n, { full: true, quote: true, lost: lost(n), after: draw }) : h('button', { type: 'button', class: `noterow ${colour(n)}`, onclick: () => openNote(n) }, h('span', { class: 'dot' }),
            h('span', {}, n.quote && h('q', { lang: textLang() }, n.quote), h('span', {}, n.problem || n.why, n.with && [' → ', h('strong', {}, n.with)]),
              h('small', {}, [n.readerName, t('type_' + n.type), t('sev_' + n.severity), n.status !== 'open' && t('d_' + n.status), lost(n)].filter(Boolean).join(' · '))))))];
      }));
  };
  draw();
  app.onNotes = draw;
}

/* The notes of one scene, each beside its passage. The passages are marked on the copy behind the text,
   with the browser's own highlighting, so nothing is added to what the author is writing in. */
function notesMargin(p, scene, { prose, page, openIn, redraw }) {
  const box = h('div', { class: 'margin' }), bar = h('div', { class: 'toolbar notesbar' });
  const loose = n => !p.scenes.some(s => s.id === n.sceneId);
  for (const n of p.notes) if (n.quote && (n.sceneId === scene.id || loose(n))) { const at = S.placeNote(p, n); if (at) n.sceneId = at.scene.id; }
  let shown = [], frame = 0;

  const measure = keep => {
    const text = scene.text;
    for (const x of shown) {
      const r = S.locate(text, x.n.quote);
      x.found = !!r;
      x.at = r ? r.at : Math.min(x.n.at || 0, text.length);
      x.end = r ? r.end : x.at;
      if (r && keep) x.n.at = r.at;
      x.lost = !r && !!x.n.quote && !S.locate(scene.heading, x.n.quote);
    }
    shown.sort((a, b) => a.at - b.at);
  };
  const draw = () => {
    const all = p.notes.filter(n => n.sceneId === scene.id && matches(n));
    shown = all.map(n => ({ n }));
    measure();
    shown = shown.filter(x => !x.n.missing || x.found);
    const apart = p.notes.filter(n => n.missing && matches(n) && (n.sceneId === scene.id || loose(n)) && !shown.some(x => x.n === n)).length;
    const i = shown.findIndex(x => x.n.id === app.sel.note);
    const step = d => { const x = shown[i < 0 ? (d > 0 ? 0 : shown.length - 1) : (i + d + shown.length) % shown.length]; if (x) activate(x.n.id, true); };
    const open = p.notes.filter(n => n.sceneId === scene.id && S.isOpen(n)).length;
    if (open) openIn.set(scene.id, open); else openIn.delete(scene.id);
    redraw(); drawNav();
    bar.replaceChildren(...[noteFilters(draw), app.noteFilter.pattern && button(`${app.noteFilter.pattern} ×`, () => { app.noteFilter.pattern = ''; draw(); }, 'chip'),
      h('span', { class: 'spacer' }), apart > 0 && button(t('nApart', { n: apart }), () => { app.view = 'notesList'; render(); }, 'small'),
      shown.length > 0 && [button('◀', () => step(-1), 'small', t('previous')), h('span', { class: 'muted' }, `${i < 0 ? '–' : i + 1} / ${shown.length}`), button('▶', () => step(1), 'small', t('next'))]].flat(Infinity).filter(Boolean));
    for (const x of shown) {
      const full = x.n.id === app.sel.note, fix = full && S.fixRange(scene.text, x.n);
      x.card = noteCard(x.n, { full, lost: x.lost && t('passageChanged'), onopen: () => activate(full ? null : x.n.id), after: draw, fix: fix && (() => applyFix(x.n)) });
    }
    box.replaceChildren(...(shown.length ? shown.map(x => x.card) : [h('p', { class: 'hint' }, t(p.notes.length ? 'noNotesScene' : 'noNotesYet'))]));
    layout();
  };
  const layout = () => {
    const node = prose.copy.firstChild, top0 = box.getBoundingClientRect().top, marks = { language: [], clarity: [], story: [], active: [] };
    for (const x of shown) {
      const r = document.createRange();
      r.setStart(node, x.at); r.setEnd(node, Math.max(x.end, Math.min(x.at + 1, node.length)));
      x.want = Math.max(0, r.getBoundingClientRect().top - top0);
      if (x.found) marks[x.n.id === app.sel.note ? 'active' : colour(x.n)].push(r);
      x.high = x.card.offsetHeight + 8;
    }
    if (globalThis.Highlight) for (const [k, ranges] of Object.entries(marks)) CSS.highlights.set('note-' + k, new Highlight(...ranges));
    // The open note sits beside its passage; the others give way, upwards and downwards.
    const a = Math.max(0, shown.findIndex(x => x.n.id === app.sel.note));
    shown.forEach((x, i) => { x.top = i > a ? Math.max(x.want, shown[i - 1].top + shown[i - 1].high) : x.want; });
    for (let i = a - 1; i >= 0; i--) shown[i].top = Math.min(shown[i].want, shown[i + 1].top - shown[i].high);
    shown.forEach((x, i) => { x.top = Math.max(x.top, i ? shown[i - 1].top + shown[i - 1].high : 0); x.card.style.top = `${x.top}px`; });
    const last = shown[shown.length - 1];
    box.style.minHeight = last ? `${last.top + last.high}px` : '';
  };
  const activate = (id, go) => {
    app.sel.note = id;
    draw();
    const x = go && shown.find(y => y.n.id === id);
    if (x) page.scrollTop += box.getBoundingClientRect().top + x.want - page.getBoundingClientRect().top - page.clientHeight / 3;
  };
  const applyFix = n => {
    const r = S.fixRange(scene.text, n);
    if (!r) return;
    const top = page.scrollTop, text = scene.text;
    prose.area.focus({ preventScroll: true });
    prose.area.setSelectionRange(r.at, r.end);
    document.execCommand('insertText', false, n.with);         // keeps the browser's own undo
    page.scrollTop = top;
    const before = n.status, done = scene.text;
    n.status = 'fixed'; touch(); draw();
    toast(t('applied'), { action: { label: t('undo'), run: () => {
      if (app.p !== p || scene.text !== done) return;
      scene.text = text; n.status = before; touch(); render();
    } } });
  };
  prose.area.addEventListener('click', () => {
    const at = prose.area.selectionStart, x = at === prose.area.selectionEnd && shown.find(y => y.found && at >= y.at && at <= y.end);
    if (x && x.n.id !== app.sel.note) activate(x.n.id);
  });
  new ResizeObserver(() => { if (box.isConnected) layout(); }).observe(prose.copy);
  app.onNotes = draw;
  return { box, bar,
    update(typed) {
      if (!typed) return draw();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!box.isConnected) return;
        const was = shown.map(x => x.lost);
        const before = [...shown];
        measure(true);
        if (before.some((x, i) => x.lost !== was[i])) draw(); else layout();
      });
    },
    arrive() { if (app.noteGoto) { app.noteGoto = false; activate(app.sel.note, true); } } };
}

/* ───────────── history ───────────── */

function historyView(main) {
  const p = app.p, body = h('div', { class: 'list-body' }), detail = h('div', { class: 'detail' });
  main.append(h('div', { class: 'list' }, h('div', { class: 'list-head' }, h('strong', {}, t('history'))), h('p', { class: 'hint' }, t('historyIntro')), body,
    h('div', { class: 'list-actions' }, button(t('markVersion'), guard(markVersion)))), detail);

  const restore = (v, all, fn) => guard(async () => {
    await keepVersion('restore', v.state.layers && all ? fullState(p) : S.textState(p));
    beforeEdit(); fn(); touch(); render(); toast(t('restored'));
  });
  const show = v => {
    const rows = S.compareVersion(p, v.state);
    detail.replaceChildren(h('div', { class: 'narrow' }, h('h2', {}, when(v.at)), h('p', { class: 'muted' }, `${t('r_' + v.reason)} · ${words(v.words)}`),
      h('div', { class: 'row' }, button(t('restoreAll'), restore(v, true, () => {
        S.restoreAll(p, v.state);
        if (v.state.layers) Object.assign(p, S.clone(v.state.layers));
        addReview(p, v.state.review);
      }), 'primary')),
      v.state.layers && h('p', { class: 'hint' }, t('withLayers')),
      h('h3', {}, t('scenes')),
      rows.map(r => {
        const box = h('div');
        const d = h('details', { class: 'version', ontoggle: () => {
          if (!d.open || box.firstChild) return;
          const old = [r.scene.heading, r.scene.text].filter(Boolean).join('\n'), now = r.current ? [r.current.heading, r.current.text].filter(Boolean).join('\n') : old;
          box.append(r.state === 'same' ? h('p', { class: 'hint' }, t('sameText')) : button(t('restoreScene'), restore(v, false, () => { app.sel.scene = S.restoreScene(p, v.state, r.scene.id).id; }), 'small primary'),
            r.state === 'changed' && h('p', { class: 'hint' }, t('legend')),
            h('div', { class: 'compare', lang: textLang() }, r.state === 'changed' ? S.diff(old, now).map(([k, x]) => (k === 'same' ? x : h(k === 'del' ? 'del' : 'ins', {}, x))) : old));
        } }, h('summary', {}, `${r.n}. ${sceneLabel(r.scene)}`, h('span', { class: 'tag ' + r.state }, t(r.state))), box);
        return d;
      })));
  };

  db.of('versions', p.id).then(list => {
    if (app.p !== p) return;
    list.sort((a, b) => b.at.localeCompare(a.at));
    if (!list.length) return detail.append(h('p', { class: 'muted' }, t('noVersions')));
    const draw = cur => {
      app.sel.history = cur.id;
      body.replaceChildren(...list.map(v => h('div', { class: 'item' + (v === cur ? ' active' : '') },
        h('button', { type: 'button', 'aria-current': v === cur ? 'true' : null, onclick: () => draw(v) }, h('b', {}, when(v.at)), h('small', {}, `${t('r_' + v.reason)} · ${words(v.words)}`)))));
      show(cur);
    };
    draw(list.find(v => v.id === app.sel.history) || list[0]);
  }).catch(e => toast(t('failed', { error: e.message })));
}

/* ───────────── settings ───────────── */

function settingsView(main) {
  const p = app.p, f = app.folder;
  const front = bound(p, 'front', { label: t('opening'), hint: t('openingHint'), rows: 4 });
  const title = field(t('title'), h('input', { type: 'text', value: p.title, lang: textLang(), oninput: e => {
    beforeEdit(); S.setTitle(p, e.target.value); $('textarea', front).value = p.front; touch();
    const o = $(`#top option[value="${CSS.escape(p.id)}"]`); if (o) o.textContent = titleOf(p);
  } }));
  main.append(h('div', { class: 'detail' }, h('div', { class: 'narrow' }, h('h2', {}, t('settings')), title,
    field(t('textLang'), h('select', { value: p.lang, onchange: e => { p.lang = e.target.value; touch(); } }, h('option', { value: 'pt' }, t('portuguese')), h('option', { value: 'en' }, t('english'))), t('textLangHint')),
    front,
    h('h3', {}, t('overview')), h('p', {}, `${words(p.scenes.reduce((n, s) => n + wordsIn(s), 0))} · ${scenesN(p.scenes.length)}`),
    h('p', { class: 'muted' }, t('created', { date: when(p.created) })),
    h('h3', {}, t('whereTitle')), h('p', {}, f ? t('inFolder', { name: f.handle.name }) : t('inBrowser')),
    h('div', { class: 'row' }, f ? button(t('stopFolder'), guard(stopFolder)) : button(t('saveFolder'), guard(saveToFolder), 'primary'), button(t('saveCopy'), guard(saveCopy))),
    h('h3', {}, t('backupTitle')), h('p', {}, t('backupText'), ' ', prefs.get('backup') ? t('backupLast', { date: when(prefs.get('backup')) }) : t('backupNever')),
    h('div', { class: 'row' }, button(t('saveAll'), guard(saveAll)), button(t('openCopy'), guard(openCopy))),
    h('h3', {}, t('dangerTitle')), button(t('deleteText'), guard(deleteText), 'danger'))));
}

const VIEWS = { manuscript: manuscriptView, readers: readersView, reports: reportsView, notesList: notesView, history: historyView, settings: settingsView, ...Object.fromEntries(LAYER_KEYS.map(k => [k, layerView(k)])) };

/* ───────────── as one of the Fantoma tools ─────────────
 *
 * The same files also work opened from the disk; there, none of this applies. The link back, and when to
 * hide it, follow shared/app.js, which Screve does not load: it adds inline styles and a panel of its own.
 */

const HUB = /^https?:$/.test(location.protocol) && /\/tools\/screve\/(?:index\.html)?$/.test(location.pathname) ? new URL('../../', location.href).href : '';
const installed = () => ['standalone', 'minimal-ui', 'window-controls-overlay'].some(m => matchMedia(`(display-mode: ${m})`).matches);
const fromHub = (() => {
  const key = 'fantoma:from-hub', now = location.hash === '#from-hub';
  if (now) history.replaceState(history.state, '', location.pathname + location.search);
  try { if (now) sessionStorage.setItem(key, '1'); return sessionStorage.getItem(key) === '1'; } catch { return now; }
})();
async function install() {
  const e = app.install;
  app.install = null;
  e.prompt();
  await e.userChoice;
  drawHeader();
}
addEventListener('beforeinstallprompt', e => { e.preventDefault(); app.install = e; if (db.it) drawHeader(); });
addEventListener('appinstalled', () => { app.install = null; drawHeader(); });
if (HUB && navigator.serviceWorker) addEventListener('load', () => {
  navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' }).catch(e => console.warn('sw', e));
});

/* ───────────── start ───────────── */

document.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') { e.preventDefault(); guard(markVersion)(); }
});
document.addEventListener('click', e => { const m = $('.menu[open]'); if (m && !m.contains(e.target)) m.open = false; });
document.addEventListener('visibilitychange', guard(async () => {
  if (document.hidden) { rememberCaret(); await save(); } else if (app.p) { await newerElsewhere(); await syncFolder(); }
}));
addEventListener('beforeunload', e => { if (dirty) { save(); e.preventDefault(); } });
setInterval(() => { if (!document.hidden) syncFolder(); }, 3000);

(async () => {
  app.lang = prefs.get('lang') || (/^pt/i.test(navigator.language) ? 'pt' : 'en');
  try {
    await db.open();
    navigator.storage?.persist?.().catch(() => {});
    await readList();
  } catch (e) {
    console.error(e);
    setBanner('storage', { text: () => t('noStorage'), buttons: () => [] });
    return render();
  }
  const last = prefs.get('last');
  const id = (app.list.find(x => x.id === last) || app.list[0] || {}).id;
  if (id) await openText(id, { check: false }); else render();
  await checkBackup();
})();

/* For testing from the console. */
globalThis.ScreveApp = { app, db, importFile, openCopyFile, save, syncFolder, render, fileAnswer };
})();

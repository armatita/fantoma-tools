/* Screve — the logic with no interface and no storage: scenes, import and export,
 * versions, the folder format and text comparison.
 *
 * Loaded as a plain script (no modules), so the page also works opened straight off disk.
 *
 * The promise this file keeps: joinText(parseText(x)) === x, for any text. A scene is
 * therefore stored as the exact pieces of the file it came from:
 *
 *   brk      the break before it, as written ("#\n", "***\n\n", or blank lines)
 *   heading  the printed heading lines
 *   sep      what stood between heading and text
 *   text     the prose
 *   after    trailing blank space
 */
(function (root) {
'use strict';

const FORMAT = 'screve';
const VERSION = 2;                          // 2 added readers, reports and notes

const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');
const clone = x => JSON.parse(JSON.stringify(x));
const slug = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/* A word starts with a letter or a digit, so a dialogue dash on its own is not one. */
const countWords = s => (String(s || '').match(/[\p{L}\p{N}]\S*/gu) || []).length;

/* Fast non-cryptographic hash (cyrb53), used only to notice changes. */
function hash(str) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36) + '.' + str.length.toString(36);
}

/* ───────────── data model ───────────── */

const STATUSES = ['', 'draft', 'planned'];

const newScene = (o = {}) => ({ id: uid(), brk: '', heading: '', sep: '', text: '', after: '',
  status: '', synopsis: '', povId: '', locationId: '', storyTime: '', notes: '', ...o });

/* The hidden layers. Order in each list is the order the author gave them. */
const LAYERS = {
  characters: () => ({ id: uid(), name: '', aliases: '', role: '', description: '', notes: '' }),
  locations: () => ({ id: uid(), name: '', description: '', notes: '', files: [] }),
  events: () => ({ id: uid(), title: '', when: '', onPage: true, sceneIds: [], characterIds: [], locationId: '', description: '' }),
  world: () => ({ id: uid(), title: '', text: '', source: '', link: '', files: [] }),
};

/* Readers with a key and no text of their own use the text in readers.js. `layers` is what they get besides the story. */
const newReader = (o = {}) => ({ id: uid(), key: '', name: '', brief: '', layers: [], notes: false, question: '', ...o });
const defaultReaders = () => [
  { key: 'first', notes: true },
  { key: 'language', notes: true },
  { key: 'continuity', notes: true, layers: ['sceneNotes', 'characters', 'locations', 'events', 'world'] },
  { key: 'science', notes: true, layers: ['world'] },
  { key: 'magazine' },
  { key: 'mentor', layers: ['sceneNotes', 'characters', 'locations', 'events', 'world', 'reports'] },
].map(r => newReader({ ...r, id: r.key }));

/* readers, what was asked of them, what they answered, and the notes in the margin */
const REVIEW = ['readers', 'requests', 'reports', 'notes'];

function newProject(o = {}) {
  const p = { format: FORMAT, version: VERSION, id: uid(), rev: 0, created: new Date().toISOString(),
    title: '', lang: 'pt', front: '', eol: '\n', bom: false, scenes: [],
    kind: '', explain: '', rules: '', readers: defaultReaders(), requests: [], reports: [], notes: [], ...o };
  for (const k of Object.keys(LAYERS)) p[k] = p[k] || [];
  if (!p.scenes.length) p.scenes = [newScene()];
  return p;
}

/* Accept a project from a file, a folder or an older version. Throws if it cannot be trusted. */
function normalize(p) {
  if (!p || p.format !== FORMAT || typeof p.id !== 'string' || !Array.isArray(p.scenes)) throw new Error('format');
  if (p.version > VERSION) throw new Error('newer');
  const out = newProject({ ...p, version: VERSION });
  out.scenes = out.scenes.map(s => newScene(s));
  const seen = new Set();
  for (const s of out.scenes) { if (seen.has(s.id)) s.id = uid(); seen.add(s.id); }
  for (const [k, make] of Object.entries(LAYERS)) out[k] = out[k].map(x => ({ ...make(), ...x }));
  for (const k of REVIEW) if (!Array.isArray(out[k])) out[k] = k === 'readers' ? defaultReaders() : [];
  out.readers = out.readers.map(r => newReader(r));
  return out;
}

/* The title lives in the opening of the file too ("# Title"): keep both the same. */
function setTitle(p, title) {
  p.title = title;
  const line = title.replace(/\s+/g, ' ').trim();
  if (/^\s*# .*$/m.test(p.front) && line) p.front = p.front.replace(/^(\s*)# .*$/m, (_, lead) => `${lead}# ${line}`);
}

/* ───────────── reading a manuscript ───────────── */

const MONTHS = 'january|february|march|april|may|june|july|august|september|october|november|december';
const MESES = 'janeiro|fevereiro|março|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro';
const NUMBER = '(?:\\d{1,3}|[ivxlc]{1,7}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve'
  + '|first|second|third|fourth|fifth|um|uma|dois|duas|três|quatro|cinco|seis|sete|oito|nove|dez|onze|doze'
  + '|primeir[ao]|segund[ao]|terceir[ao]|quart[ao]|quint[ao])';
const RE_SECTION = new RegExp(`^(?:act|part|chapter|book|scene|ato|acto|parte|cap[ií]tulo|livro|cena)\\s+${NUMBER}(?:\\s*[.:–—-]\\s*.{0,70})?$`, 'iu');
const RE_NAMED = /^(?:prologue|epilogue|interlude|pr[óo]logo|ep[íi]logo|interl[úu]dio)$/iu;
const RE_DATE_EN = new RegExp(`^(?:${MONTHS})\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{3,4}$`, 'i');
const RE_DATE_PT = new RegExp(`^\\d{1,2}\\.?º?\\s+de\\s+(?:${MESES})(?:\\s+de\\s+\\d{3,4})?$`, 'iu');
const RE_BREAK = /^(?:#|\*\s*\*\s*\*|\*|-{3,}|~{3,}|⁂)$/;
const RE_END = /^(?:the end|fim|o fim)\.?$/i;
const RE_MD_HEADING = /^#{1,6}\s+\S/;

const isCaps = t => t.length >= 3 && t.length <= 60 && /^[\p{Lu}\p{N}]/u.test(t) && /\p{Lu}/u.test(t)
  && !/\p{Ll}/u.test(t) && !/[.!?…,;:]$/.test(t);
const startsScene = t => !RE_END.test(t) && (RE_SECTION.test(t) || RE_NAMED.test(t) || RE_DATE_EN.test(t)
  || RE_DATE_PT.test(t) || RE_MD_HEADING.test(t) || isCaps(t));
/* "Act 1" then "Chapter 1", or "Capítulo 2" then a date: one heading in two lines, not an empty scene and another. */
const goesUnder = (t, above) => RE_SECTION.test(above) && (RE_DATE_EN.test(t) || RE_DATE_PT.test(t)
  || (RE_SECTION.test(t) && t.split(/\s/)[0].toLowerCase() !== above.split(/\s/)[0].toLowerCase()));
const looksLikeHeading = t => t.length <= 80 && !/^[“"'‘«\-—–(•*]/.test(t) && !/[.!?…:;,”"»]$/.test(t);

function guessLanguage(text) {
  const sample = text.slice(0, 60000).toLowerCase();
  const n = re => (sample.match(re) || []).length;
  const pt = n(/(?<!\p{L})(?:que|não|uma|para|com|ele|ela|era|os|da|seu|sua|mais|então)(?!\p{L})/gu);
  const en = n(/(?<!\p{L})(?:the|and|of|to|was|he|she|it|that|with|his|her|had)(?!\p{L})/gu);
  return pt > en ? 'pt' : 'en';
}

/* Split a manuscript into its opening (title, author) and scenes, losing nothing. */
function parseText(raw, fallbackTitle = '') {
  let src = String(raw);
  const bom = src.charCodeAt(0) === 0xFEFF;
  if (bom) src = src.slice(1);
  const crlf = (src.match(/\r\n/g) || []).length, breaks = (src.match(/\r\n?|\n/g) || []).length;
  const eol = crlf && crlf === breaks ? '\r\n' : '\n';
  const mixed = eol === '\n' && src.includes('\r');
  src = src.replace(/\r\n?/g, '\n');

  const lines = src.split('\n');
  const at = [0];
  for (const l of lines) at.push(at[at.length - 1] + l.length + 1);
  const pos = i => Math.min(at[i], src.length);

  let i = 0, title = '', m;
  const skipBlank = () => { while (i < lines.length && !lines[i].trim()) i++; };
  skipBlank();
  if (i < lines.length && (m = lines[i].match(/^# +(.+)$/)) && !startsScene(m[1].trim())) {
    title = m[1].trim(); i++; skipBlank();
    if (i < lines.length && /^(?:by|por|de)\s+\S.{0,60}$/i.test(lines[i].trim()) && !/[.!?…]$/.test(lines[i].trim())) { i++; skipBlank(); }
    if (i < lines.length && /^\*?[\d.,\s]+(?:words|palavras)\*?$/i.test(lines[i].trim())) { i++; skipBlank(); }
  } else i = 0;
  let front = src.slice(0, pos(i));

  // First pass: where each scene starts, and which of its lines are heading.
  const found = [];
  let cur = null;
  const start = n => { cur = { from: n, head: [], textLine: -1, open: true }; found.push(cur); };
  for (let n = i; n < lines.length; n++) {
    const t = lines[n].trim();
    if (RE_BREAK.test(t)) { start(n); cur.broken = true; continue; }
    const trigger = startsScene(t);
    if (!cur || (trigger && !(cur.open && (!cur.head.length || (cur.head.length < 4 && goesUnder(t, lines[cur.head[cur.head.length - 1]].trim())))))) start(n);
    if (!cur.open || !t) continue;
    // A short title-case line ending in "." still belongs to a heading it follows (a place, usually).
    const words = t.replace(/\.$/, '').split(/\s+/).filter(w => /^\p{L}{4,}/u.test(w));
    const follower = cur.head.length > 0 && t.length <= 70 && words.length > 1
      && words.filter(w => /^\p{Lu}/u.test(w)).length / words.length >= .6
      && looksLikeHeading(t.replace(/\.$/, '')) && !/[.!?]\s/.test(t);
    if (!RE_END.test(t) && cur.head.length < 4 && (trigger || looksLikeHeading(t) || follower)) { cur.head.push(n); continue; }
    cur.open = false; cur.textLine = n;
  }

  // Second pass: cut the source at those places.
  const scenes = [];
  found.forEach((f, k) => {
    const end = k + 1 < found.length ? pos(found[k + 1].from) : src.length;
    const from = pos(f.from);
    if (!f.head.length && f.textLine < 0) {          // nothing in it: keep its characters, not a scene
      const rest = src.slice(from, end);
      if (scenes.length) scenes[scenes.length - 1].after += rest; else front += rest;
      return;
    }
    const s = newScene();
    const h0 = f.head.length ? pos(f.head[0]) : -1;
    const h1 = f.head.length ? pos(f.head[f.head.length - 1]) + lines[f.head[f.head.length - 1]].length : -1;
    const t0 = f.textLine >= 0 ? pos(f.textLine) : -1;
    s.brk = src.slice(from, h0 >= 0 ? h0 : t0);
    if (h0 >= 0) s.heading = src.slice(h0, h1);
    if (t0 >= 0) {
      if (h0 >= 0) s.sep = src.slice(h1, t0);
      const body = src.slice(t0, end);
      s.text = body.replace(/\s+$/, '');
      s.after = body.slice(s.text.length);
    } else s.after = src.slice(h1, end);
    scenes.push(s);
  });
  return { title: title || fallbackTitle, front, eol, bom, mixed, scenes, lang: guessLanguage(src) };
}

const joinScene = s => s.brk + s.heading + (s.heading && s.text ? s.sep || '\n' : '') + s.text + s.after;

/* The whole text again. With { file: true }, exactly as it should be written to disk. */
function joinText(p, { file = false } = {}) {
  let out = p.front;
  p.scenes.forEach((s, i) => {
    out += joinScene(s);
    if (i < p.scenes.length - 1 && !out.endsWith('\n')) out += '\n\n';
  });
  if (!file) return out;
  if (p.eol === '\r\n') out = out.replace(/\n/g, '\r\n');
  return (p.bom ? '\uFEFF' : '') + out;
}

/* After scenes are added or moved, each must still begin where a reader (and a later import) can see it. */
function ensureBreaks(p) {
  p.scenes.forEach((s, i) => {
    if (i && !s.brk.trim() && !startsScene(s.heading.split('\n')[0].trim())) s.brk = '#\n';
    if (i < p.scenes.length - 1 && !s.after.includes('\n')) s.after = '\n\n';
  });
}

const sceneWords = s => countWords(s.heading) + countWords(s.text);

/* ───────────── scene operations ───────────── */

const sceneOps = {
  addAfter(p, i) {
    const s = newScene({ brk: p.scenes.length ? '#\n' : '' });
    p.scenes.splice(i + 1, 0, s);
    ensureBreaks(p);
    return s;
  },
  split(p, i, at) {
    const s = p.scenes[i], left = s.text.slice(0, at).replace(/\s+$/, ''), right = s.text.slice(at).replace(/^\s+/, '');
    if (!right || !left) return null;
    const next = newScene({ brk: '#\n', text: right, after: s.after, status: s.status, povId: s.povId, locationId: s.locationId });
    s.text = left; s.after = '\n\n';
    p.scenes.splice(i + 1, 0, next);
    ensureBreaks(p);
    return next;
  },
  merge(p, i) {
    const a = p.scenes[i], b = p.scenes[i + 1];
    if (!b) return null;
    const tail = b.heading + (b.heading && b.text ? b.sep || '\n' : '') + b.text;
    // Join with the kind of paragraph break the author uses.
    a.text = [a.text, tail].filter(Boolean).join((a.text + b.text).includes('\n\n') ? '\n\n' : '\n');
    a.after = b.after;
    for (const k of ['synopsis', 'notes']) a[k] = [a[k], b[k]].filter(x => x.trim()).join('\n\n');
    for (const e of p.events) if (e.sceneIds.includes(b.id) && !e.sceneIds.includes(a.id)) e.sceneIds.push(a.id);
    p.scenes.splice(i + 1, 1);
    ensureBreaks(p);
    return a;
  },
  move(p, i, d) {
    const j = i + d;
    if (j < 0 || j >= p.scenes.length) return null;
    [p.scenes[i], p.scenes[j]] = [p.scenes[j], p.scenes[i]];
    ensureBreaks(p);
    return p.scenes[j];
  },
  /* Links from the timeline are left alone, so that a scene brought back finds them. */
  remove(p, i) {
    const [gone] = p.scenes.splice(i, 1);
    if (!p.scenes.length) p.scenes.push(newScene());
    ensureBreaks(p);
    return gone;
  },
};

/* ───────────── versions ───────────── */

const textState = p => clone({ title: p.title, front: p.front, eol: p.eol, bom: p.bom, scenes: p.scenes });
const signature = st => hash(JSON.stringify([st.title, st.front, st.scenes.map(s => newKeys.map(k => s[k]))]));
const newKeys = Object.keys(newScene());

const sameScene = (a, b) => a.heading === b.heading && a.text === b.text;

/* What a version holds, scene by scene, against the text as it is now. */
function compareVersion(p, state) {
  const now = new Map(p.scenes.map(s => [s.id, s]));
  return state.scenes.map((s, i) => ({ scene: s, n: i + 1, current: now.get(s.id) || null,
    state: !now.has(s.id) ? 'gone' : sameScene(s, now.get(s.id)) ? 'same' : 'changed' }));
}

/* Bring one scene back. Private notes of a scene that still exists are kept as they are now. */
function restoreScene(p, state, id) {
  const old = state.scenes.find(s => s.id === id);
  const now = p.scenes.find(s => s.id === id);
  if (now) { Object.assign(now, { heading: old.heading, sep: old.sep, text: old.text }); ensureBreaks(p); return now; }
  // Put it after the nearest earlier scene that still exists.
  const back = clone(old);
  let at = 0;
  for (let i = state.scenes.indexOf(old) - 1; i >= 0; i--) {
    const j = p.scenes.findIndex(s => s.id === state.scenes[i].id);
    if (j >= 0) { at = j + 1; break; }
  }
  p.scenes.splice(at, 0, back);
  ensureBreaks(p);
  return back;
}

function restoreAll(p, state) {
  const st = clone(state);
  Object.assign(p, { title: st.title, front: st.front, eol: st.eol, bom: st.bom, scenes: st.scenes.map(s => newScene(s)) });
}

/* Automatic versions: all of the last week, then the last one of each day. The rest are never thinned. */
function versionsToDrop(list, now = Date.now()) {
  const week = 7 * 864e5, keptDays = new Set(), drop = [];
  for (const v of [...list].sort((a, b) => b.at.localeCompare(a.at))) {
    if (v.reason !== 'auto' || now - Date.parse(v.at) < week) continue;
    const day = v.at.slice(0, 10);
    if (keptDays.has(day)) drop.push(v.id); else keptDays.add(day);
  }
  return drop;
}

/* ───────────── comparing two texts ───────────── */

function lcs(a, b) {
  const out = [];
  let s = 0, ea = a.length, eb = b.length;
  while (s < ea && s < eb && a[s] === b[s]) out.push(['same', a[s++]]);
  const tail = [];
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { tail.unshift(['same', a[--ea]]); eb--; }
  const A = a.slice(s, ea), B = b.slice(s, eb), w = B.length + 1;
  if (A.length * B.length > 4e6) return [...out, ...A.map(x => ['del', x]), ...B.map(x => ['add', x]), ...tail];
  const L = new Uint32Array((A.length + 1) * w);
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--)
    L[i * w + j] = A[i] === B[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
  let i = 0, j = 0;
  while (i < A.length && j < B.length) {
    if (A[i] === B[j]) { out.push(['same', A[i++]]); j++; }
    else if (L[(i + 1) * w + j] >= L[i * w + j + 1]) out.push(['del', A[i++]]);
    else out.push(['add', B[j++]]);
  }
  while (i < A.length) out.push(['del', A[i++]]);
  while (j < B.length) out.push(['add', B[j++]]);
  return [...out, ...tail];
}

/* Runs of ['same' | 'del' | 'add', text] that turn `from` into `to`: by line first, then by word. */
function diff(from, to) {
  const lines = s => s.match(/[^\n]*\n|[^\n]+$/g) || [];
  const words = s => s.match(/\s+|[^\s]+/g) || [];
  const out = [];
  const push = (kind, text) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last[0] === kind) last[1] += text; else out.push([kind, text]);
  };
  let del = '', add = '';
  const flush = () => {
    if (del && add) for (const [k, t] of lcs(words(del), words(add))) push(k, t);
    else { push('del', del); push('add', add); }
    del = add = '';
  };
  for (const [k, t] of lcs(lines(from), lines(to))) {
    if (k === 'same') { flush(); push('same', t); } else if (k === 'del') del += t; else add += t;
  }
  flush();
  return out;
}

/* ───────────── a text as a folder ─────────────
 *
 *   story.json         marker, title, language, scene order
 *   scenes/NN-name.md  one scene per file: a JSON header, then the prose
 *   layers/*.json      characters, locations, timeline, world, attached files
 *   assets/            the attached files themselves
 *   reports/*.md       what each reader wrote, as a plain document
 *   review/*.json      readers, requests, notes
 *   requests/*.md      requests waiting for an answer (answered ones move to requests/answered/)
 *   inbox/*.md         where an agent leaves its answers; the app reads them and removes them
 */

const FOLDER_FORMAT = 'screve-folder';
const LAYER_FILES = { characters: 'layers/characters.json', locations: 'layers/locations.json',
  events: 'layers/timeline.json', world: 'layers/world.json' };
const FOLDER_README = `# Pasta de um texto do Screve / A Screve text folder

Cada cena está em \`scenes/\`: um cabeçalho em JSON e, por baixo, o texto. O que está em \`layers/\` é
privado do autor. Os relatórios dos leitores estão em \`reports/\`. O Screve grava aqui sozinho e, enquanto
está aberto, repara em ficheiros mudados por outro editor. Um agente começa por \`AGENTS.md\`.

Each scene is in \`scenes/\`: a JSON header, then the prose. What is in \`layers/\` is private to the author.
The readers' reports are in \`reports/\`. Screve saves here by itself and, while open, notices files changed
by another editor. An agent starts at \`AGENTS.md\`.
`;
const FOLDER_AGENTS = `# Instructions for agents

This folder is a text written in Screve. The author asks for readers; you answer as those readers.

1. Each file directly inside \`requests/\` is a request waiting for an answer. Ignore \`requests/answered/\`.
2. Answer each request on its own, as a new reader. If you can start subagents, use one per request and give it only the path of its request.
3. A reader reads its request file and nothing else. The request already holds everything that reader may know. Do not open \`scenes/\`, \`layers/\`, \`reports/\`, \`review/\` or another request: a first reader who knows the author's secrets is of no use.
4. Follow the role and the answer format given in the request.
5. Write the answer to \`inbox/<name of the request file>\`, in one go. Screve reads it from there and files it.
6. Write nowhere else. Never edit the text, the layers, the reports or the notes, and never write or rewrite the story.
7. A request may ask for the reports of other readers (the mentor does). It includes them itself. If others are still waiting, tell the author to ask for the mentor again after they arrive.
`;

const withHeader = (meta, body) => `---\n${JSON.stringify(meta, null, 2)}\n---\n${body}\n`;
function readHeader(text) {
  const t = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const end = t.indexOf('\n---\n', 3);
  if (!t.startsWith('---\n') || end < 0) throw new Error('header');
  return { meta: JSON.parse(t.slice(4, end)), body: t.slice(end + 5).replace(/\n$/, '') };
}

function sceneFileNames(p) {
  const width = Math.max(2, String(p.scenes.length).length);
  return p.scenes.map((s, i) => {
    const label = slug((s.heading.split('\n')[0] || s.text.trim().split(/\s+/).slice(0, 5).join(' ')).slice(0, 60)).slice(0, 40).replace(/-$/, '');
    return `${String(i + 1).padStart(width, '0')}${label ? '-' + label : ''}.md`;
  });
}

function reportFileNames(p) {
  const seen = new Set();
  return p.reports.map(x => {
    const base = `${String(x.date).slice(0, 10)}-${slug(x.readerName).slice(0, 50) || 'report'}`;
    let name = base;
    for (let n = 2; seen.has(name); n++) name = `${base}-${n}`;
    seen.add(name);
    return `${name}.md`;
  });
}

const extOf = name => (String(name || '').match(/\.[a-z0-9]{1,8}$/i) || [''])[0].toLowerCase();
const assetPath = a => (a.request ? `requests/${a.done ? 'answered/' : ''}${a.name}` : `assets/${a.id}${extOf(a.name)}`);
const attached = p => [...p.locations, ...p.world].flatMap(x => x.files || []).concat((p.requests || []).map(x => x.file));
/* Where an attached file goes. A request waits in requests/ until it is answered. */
const isAsset = path => /^(?:assets|requests)\//.test(path);

/* → Map path → text. Attached files are listed but their bytes are the caller's business. */
function toFolder(p) {
  const files = new Map(), names = sceneFileNames(p);
  const json = v => JSON.stringify(v, null, 2) + '\n';
  p.scenes.forEach((s, i) => { const { text, ...meta } = s; files.set(`scenes/${names[i]}`, withHeader(meta, text)); });
  for (const [k, path] of Object.entries(LAYER_FILES)) files.set(path, json(p[k]));
  files.set('layers/assets.json', json(attached(p).filter(a => !a.request).map(a => ({ ...a, file: assetPath(a) }))));
  const reports = reportFileNames(p);
  p.reports.forEach((x, i) => files.set(`reports/${reports[i]}`, x.text + '\n'));
  files.set('review/reports.json', json(p.reports.map(({ text, ...meta }, i) => ({ ...meta, file: reports[i] }))));
  for (const k of ['readers', 'requests', 'notes']) files.set(`review/${k}.json`, json(p[k]));
  files.set('README.md', FOLDER_README);
  files.set('AGENTS.md', FOLDER_AGENTS);
  files.set('CLAUDE.md', '@AGENTS.md\n');
  // Last, because it is what makes the new scene files count.
  files.set('story.json', json({ format: FOLDER_FORMAT, version: VERSION, id: p.id, created: p.created, title: p.title,
    lang: p.lang, kind: p.kind, explain: p.explain, rules: p.rules, front: p.front, eol: p.eol, bom: p.bom, scenes: names }));
  return files;
}

/* read(path) → Promise<string|null>. Any missing or damaged file is an error, never a silent gap. */
async function fromFolder(read) {
  const need = async (path, parse) => {
    const t = await read(path);
    if (t == null) throw Object.assign(new Error('missing'), { path });
    try { return parse(t); } catch { throw Object.assign(new Error('damaged'), { path }); }
  };
  const story = await need('story.json', JSON.parse);
  if (story.format !== FOLDER_FORMAT || !Array.isArray(story.scenes)) throw Object.assign(new Error('damaged'), { path: 'story.json' });
  if (story.version > VERSION) throw new Error('newer');
  const { scenes: names, format, ...rest } = story;
  const p = { ...rest, format: FORMAT, scenes: [] };
  for (const name of names) {
    const { meta, body } = await need(`scenes/${name}`, readHeader);
    p.scenes.push({ ...meta, text: body });
  }
  for (const [k, path] of Object.entries(LAYER_FILES)) p[k] = await need(path, t => { const v = JSON.parse(t); if (!Array.isArray(v)) throw 0; return v; });
  if (story.version >= 2) {
    const list = path => need(path, t => { const v = JSON.parse(t); if (!Array.isArray(v)) throw 0; return v; });
    for (const k of ['readers', 'requests', 'notes']) p[k] = await list(`review/${k}.json`);
    p.reports = [];
    for (const { file, ...meta } of await list('review/reports.json')) p.reports.push({ ...meta, text: await need(`reports/${file}`, t => t.replace(/\r\n?/g, '\n').replace(/\n$/, '')) });
  }
  return normalize(p);
}

root.Screve = { FORMAT, VERSION, LAYERS, REVIEW, newReader, defaultReaders, isAsset, STATUSES, LAYER_FILES, FOLDER_FORMAT, uid, clone, slug, hash, countWords, sceneWords,
  newScene, newProject, normalize, setTitle, parseText, joinText, guessLanguage, startsScene, ensureBreaks, sceneOps,
  textState, signature, compareVersion, restoreScene, restoreAll, versionsToDrop, diff,
  toFolder, fromFolder, readHeader, attached, assetPath, extOf };
})(globalThis);

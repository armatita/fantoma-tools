/* Screve — the logic of readers, reports and notes. No interface, no storage.
 *
 *   buildPack    what one reader is given: role, rules, how to answer, and only its layers
 *   readAnswer   an answer → the report, and the notes found in it
 *   locate       where a quotation is in the text, forgiving quotes, dashes and spaces
 *   markdown     a report → plain blocks, which the interface turns into elements
 *
 * Answers come from outside. Everything in them is treated as text and checked before use.
 */
(function (root) {
'use strict';
const S = root.Screve, TEXTS = root.ScreveReaders;

const NOTE_TYPES = ['language', 'clarity', 'style', 'story', 'continuity', 'science'];
const SEVERITIES = ['high', 'medium', 'low'];
const DECISIONS = ['fixed', 'intentional', 'notworking', 'mistaken'];
const PACK_LAYERS = ['sceneNotes', 'characters', 'locations', 'events', 'world', 'reports'];
/* An idea to keep whose form does not work is still something to do. */
const isOpen = n => n.status === 'open' || n.status === 'notworking';
const MAX_FIX = 6;                          // words in a suggested correction; more than that is rewriting

const textHash = p => S.hash(S.joinText(p));

/* ───────────── readers ───────────── */

const readerName = (r, lang) => r.name || (r.key && TEXTS[lang].names[r.key]) || '';
const readerAbout = (r, lang) => (r.key && TEXTS[lang].about[r.key]) || '';
function readerBrief(r, lang, textLang) {
  if (r.brief) return r.brief;
  const key = r.key === 'language' ? (textLang === 'en' ? 'languageEn' : 'languagePt') : r.key;
  return (key && TEXTS[lang].briefs[key]) || '';
}
const defaultRules = lang => TEXTS[lang].rules;

/* ───────────── what a reader receives ───────────── */

/* o: { id, lang, upTo: scene id or '', question } */
function buildPack(p, r, o) {
  const T = TEXTS[o.lang], W = T.pack, F = W.f, out = [];
  const cut = o.upTo ? p.scenes.findIndex(s => s.id === o.upTo) : -1;
  const last = cut >= 0 ? cut : p.scenes.length - 1;
  const nameOf = (list, id) => (list.find(x => x.id === id) || {}).name || '';
  const line = (label, v) => (String(v || '').trim() ? `**${label}:** ${String(v).trim()}` : '');
  const block = (title, lines) => [`### ${title}`, ...lines.filter(Boolean)].join('\n\n');
  const section = (title, body) => out.push(`## ${title}`, body);
  const fenced = (title, body) => out.push(`## ${title}`, `=====\n\n${body.trim() || W.none}\n\n=====`);

  out.push(`# ${W.title}`, `${W.id}: ${o.id}`);
  section(W.role, readerBrief(r, o.lang, p.lang));
  section(W.rules, p.rules || defaultRules(o.lang));
  section(W.about, [`- ${W.titleLabel}: ${p.title.trim() || W.untitled}`, p.kind.trim() && `- ${W.kind}: ${p.kind.trim()}`, `- ${W.writtenIn}: ${W.langs[p.lang] || p.lang}`,
    `- ${W.reads}: ${['story', ...PACK_LAYERS.filter(k => r.layers.includes(k))].map(k => W.layers[k]).join(', ')}`].filter(Boolean).join('\n')
    + (cut >= 0 && cut < p.scenes.length - 1 ? '\n\n' + W.stops.replace('{n}', cut + 1).replace('{total}', p.scenes.length) : ''));
  if ((o.question || '').trim()) section(W.questions, `${W.questionsText}\n\n${o.question.trim()}`);
  section(W.answer, [W.answerText.replace('{lang}', W.langs[o.lang]).replace('{id}', o.id),
    r.notes && W.notesText.replace('{limit}', W.limits[r.key === 'language' ? 'language' : 'other'])].filter(Boolean).join('\n\n'));

  const scenes = p.scenes.map((s, i) => ({ s, n: i + 1 })).slice(0, last + 1);
  out.push(W.storyNote);
  fenced(W.story, scenes.filter(({ s }) => s.status !== 'planned' && (s.text.trim() || s.heading.trim()))
    .map(({ s, n }) => [`[${W.scene} ${n}${s.status === 'draft' ? `: ${W.draft}` : ''}]`, s.heading, s.text].filter(x => x.trim()).join('\n\n')).join('\n\n'));

  const has = k => r.layers.includes(k);
  if (has('sceneNotes')) fenced(W.sceneNotes, scenes.map(({ s, n }) => [n, [line(F.synopsis, s.synopsis), line(F.pov, nameOf(p.characters, s.povId)),
    line(F.location, nameOf(p.locations, s.locationId)), line(F.storyTime, s.storyTime), line(F.notes, s.notes)].filter(Boolean)])
    .filter(([, l]) => l.length).map(([n, l]) => block(`${W.scene} ${n}`, l)).join('\n\n'));
  if (has('characters')) fenced(W.characters, p.characters.map(x => block(x.name || '?', [line(F.aliases, x.aliases), line(F.role, x.role), line(F.description, x.description), line(F.secrets, x.notes)])).join('\n\n'));
  if (has('locations')) fenced(W.locations, p.locations.map(x => block(x.name || '?', [line(F.description, x.description), line(F.notes, x.notes)])).join('\n\n'));
  if (has('events')) fenced(W.events, p.events.map((x, i) => {
    const at = x.sceneIds.map(id => p.scenes.findIndex(s => s.id === id) + 1).filter(Boolean).sort((a, b) => a - b);
    return block(`${i + 1}. ${x.title || '?'}`, [line(F.when, x.when), x.onPage ? line(F.scenes, at.join(', ')) : `(${F.offPage})`,
      line(F.who, x.characterIds.map(id => nameOf(p.characters, id)).filter(Boolean).join(', ')), line(F.location, nameOf(p.locations, x.locationId)), line(F.description, x.description)]);
  }).join('\n\n'));
  if (has('world')) fenced(W.world, p.world.map(x => block(x.title || '?', [x.text.trim(), line(F.source, x.source), line(F.link, x.link)])).join('\n\n'));
  if (has('reports')) fenced(W.reports, p.reports.filter(x => x.readerKey !== 'mentor').map(x => {
    const mine = p.notes.filter(n => n.reportId === x.id && n.status !== 'open');
    return [`### ${x.readerName || '?'}`, x.layers && line(W.received, ['story', ...x.layers].map(k => W.layers[k]).join(', ')), x.text.trim(), line(W.reaction, x.reaction),
      mine.length && `**${W.decisions}:**\n\n` + mine.map(n => `- “${n.quote || n.problem}”: ${W.decided[n.status]}${n.comment.trim() ? `. ${n.comment.trim()}` : ''}`).join('\n')].filter(Boolean).join('\n\n');
  }).join('\n\n'));
  return out.join('\n\n') + '\n';
}

const isPack = text => Object.values(TEXTS).some(T => String(text).trimStart().startsWith(`# ${T.pack.title}\n`));

/* ───────────── finding a quotation ───────────── */

/* The text with typographic differences removed, and where each character came from. */
const folds = new Map();
function fold(text) {
  let f = folds.get(text);
  if (f) return f;
  let out = '';
  const map = [];
  const put = (s, i) => { for (const c of s) { out += c; map.push(i); } };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (/\s/.test(c)) { if (out && !out.endsWith(' ')) put(' ', i); }
    else if ('“”„«»"'.includes(c)) put('"', i);
    else if ("‘’‚'`´".includes(c)) put("'", i);
    else if ('–—−‑‐-'.includes(c)) put('-', i);
    else if (c === '…') put('...', i);
    else if ('*\u200b\u00ad\ufeff'.includes(c)) continue;
    else put(c, i);
  }
  f = { out, map };
  if (folds.size > 60) folds.clear();
  folds.set(text, f);
  return f;
}

/* → { at, end, count } in the original text, or null. */
function locate(text, quote) {
  const T = fold(text);
  const find = q => {
    if (!q) return null;
    const i = T.out.indexOf(q);
    if (i < 0) return null;
    let count = 0;
    for (let j = i; j >= 0; j = T.out.indexOf(q, j + 1)) count++;
    return { from: i, to: i + q.length - 1, count };
  };
  const q = fold(String(quote || '')).out.trim();
  const bare = q.replace(/^(?:\.\.\.|["'\s])+|(?:\.\.\.|["'\s])+$/g, '');
  let r = find(q) || find(bare);
  if (!r && bare.includes('...')) {                      // a quotation with the middle left out
    const parts = bare.split('...').map(x => x.trim()).filter(Boolean);
    const a = parts.length > 1 && find(parts[0]);
    const end = parts[parts.length - 1], b = a ? T.out.indexOf(end, a.to) : -1;
    if (a && b >= 0 && b - a.to < 500) r = { from: a.from, to: b + end.length - 1, count: a.count };
  }
  if (!r) return null;
  // A very short quotation found in several places points nowhere.
  if (r.count > 1 && bare.length < 8) return null;
  return { at: T.map[r.from], end: T.map[r.to] + 1, count: r.count };
}

/* Where a note is now: its own scene first, then any other. */
function placeNote(p, n) {
  if (!n.quote) return null;
  const own = p.scenes.find(s => s.id === n.sceneId);
  for (const s of own ? [own, ...p.scenes.filter(x => x !== own)] : p.scenes) {
    const r = locate(s.text, n.quote);
    if (r) return { scene: s, ...r };
    if (s.heading && locate(s.heading, n.quote)) return { scene: s, at: 0, end: 0, heading: true, count: 1 };
  }
  return null;
}

/* The exact words a suggestion would change, or null when it cannot be applied. */
function fixRange(text, n) {
  if (!n.with || !n.replace) return null;
  const q = locate(text, n.quote);
  if (!q) return null;
  const slice = text.slice(q.at, q.end), T = fold(slice), w = fold(n.replace).out.trim();
  const i = T.out.indexOf(w);
  if (!w || i < 0 || T.out.indexOf(w, i + 1) >= 0) return null;
  return { at: q.at + T.map[i], end: q.at + T.map[i + w.length - 1] + 1 };
}

/* ───────────── reading an answer ───────────── */

/* The end of the JSON array that starts at i, or -1. */
function arrayEnd(s, i) {
  let depth = 0, str = false;
  for (; i < s.length; i++) {
    const c = s[i];
    if (str) { if (c === '\\') i++; else if (c === '"') str = false; }
    else if (c === '"') str = true;
    else if (c === '[' || c === '{') depth++;
    else if ((c === ']' || c === '}') && --depth === 0) return i + 1;
  }
  return -1;
}
const looksLikeNotes = v => Array.isArray(v) && v.length > 0 && v.every(x => x && typeof x === 'object' && !Array.isArray(x) && (x.quote || x.problem));

/* → { requestId, name, text, notes, broken }. The notes leave the report; a block that cannot be read stays in it. */
function readAnswer(raw) {
  let text = String(raw).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const notes = [];
  let broken = false, name = '';
  // Reports kept by the first version of this tool start with a JSON header.
  const head = text.match(/^---\n(\{[\s\S]*?\n\})\n---\n/);
  if (head) try { name = clip(JSON.parse(head[1]).readerName, 120); text = text.slice(head[0].length); } catch { /* not a header after all */ }
  // With or without a code fence: copying from a chat page often loses it.
  const start = /(?:```[a-z]*[ \t]*\n\s*|(?:^|\n)json[ \t]*\n\s*)?(?:\{\s*"notes"\s*:\s*)?\[\s*\{\s*"/gi;
  let m;
  while ((m = start.exec(text))) {
    const wrapped = m[0].includes('"notes"');
    const from = m.index + m[0].indexOf(wrapped ? '{' : '['), end = arrayEnd(text, from);
    const body = end < 0 ? '' : text.slice(from, end);
    let v = null;
    for (const attempt of [body, body.replace(/,(\s*[\]}])/g, '$1')]) if (!v) try { v = JSON.parse(attempt); } catch { /* reported as broken */ }
    if (v && v.notes) v = v.notes;
    if (!looksLikeNotes(v)) { if (/"(?:quote|problem)"/.test(text.slice(from, from + 4000))) broken = true; continue; }
    notes.push(...v);
    const close = (text.slice(end).match(/^\s*```/) || [''])[0];
    text = text.slice(0, m.index) + '\n\n' + text.slice(end + close.length);
    start.lastIndex = m.index;
  }
  let requestId = '';
  const ids = Object.values(TEXTS).map(T => T.pack.id).join('|');
  const id = text.slice(0, 600).match(new RegExp(`(?:^|\\n)[#*\\s]*(?:${ids})(?: ID)?\\s*:\\s*[*\`\\s]*([a-z0-9][a-z0-9-]{5,79})[*\`]*[ \\t]*(?=\\n|$)`, 'i'));
  if (id) { requestId = id[1].toLowerCase(); text = text.slice(0, id.index) + text.slice(id.index + id[0].length); }
  text = text.replace(/^\s*(?:#\s*)?Run ID: `[^`\n]*`[ \t]*(?=\n)/, '');
  return { requestId, text: text.replace(/\n{3,}/g, '\n\n').trim(), notes, broken, name };
}

const clip = (v, n) => (v == null || typeof v === 'object' ? '' : String(v).replace(/\s+/g, ' ').trim().slice(0, n));

const newNote = (o = {}) => ({ id: S.uid(), reportId: '', readerName: '', sceneId: '', quote: '', at: 0, type: 'story', severity: 'medium', problem: '', why: '',
  replace: '', with: '', pattern: '', status: 'open', comment: '', missing: '', created: new Date().toISOString(), ...o });

/* Check raw notes against the text. `sceneIds` is the order of the scenes when the request was made,
   and `pack` what the reader was given: it tells a passage that changed from one that never existed. */
function makeNotes(p, raw, { report, sceneIds = [], pack = '' }) {
  return raw.slice(0, 1000).map(x => {
    const kind = clip(x.type ?? x.kind, 20).toLowerCase(), sev = clip(x.severity, 20).toLowerCase();
    const n = newNote({ reportId: report.id, readerName: report.readerName, sceneId: sceneIds[Number(x.scene) - 1] || '',
      quote: clip(x.quote, 600), type: NOTE_TYPES.includes(kind) ? kind : 'story', severity: SEVERITIES.includes(sev) ? sev : 'medium',
      problem: clip(x.problem, 600), why: clip(x.why, 1200), pattern: clip(x.pattern, 80), replace: clip(x.replace, 200), with: clip(x.with ?? x.correction, 200) });
    // Readers may correct words, not rewrite sentences.
    if (S.countWords(n.with) > MAX_FIX) { n.with = n.replace = ''; n.rewrite = true; }
    const place = placeNote(p, n);
    if (place) { n.sceneId = place.scene.id; n.at = place.at; }
    else if (n.quote) n.missing = pack && locate(pack, n.quote) ? 'changed' : 'never';
    return n;
  }).filter(n => n.problem || n.why);
}

/* ───────────── a report as blocks ───────────── */

function inline(s) {
  const out = [];
  const re = /\*\*(?=\S)([\s\S]*?\S)\*\*|__(?=\S)([\s\S]*?\S)__|`([^`]+)`|\*(?=[^\s*])([^*]*[^\s*])\*(?!\*)|(?<![\p{L}\p{N}])_(?=\S)([^_]*\S)_(?![\p{L}\p{N}])|\[([^\]]+)\]\((?:[^()\s]+)\)/gu;
  let i = 0, m;
  while ((m = re.exec(s))) {
    if (m.index > i) out.push(s.slice(i, m.index));
    if (m[1] ?? m[2]) out.push({ t: 'strong', c: inline(m[1] ?? m[2]) });
    else if (m[3]) out.push({ t: 'code', c: [m[3]] });
    else if (m[4] ?? m[5]) out.push({ t: 'em', c: inline(m[4] ?? m[5]) });
    else out.push(...inline(m[6]));
    i = m.index + m[0].length;
  }
  if (i < s.length) out.push(s.slice(i));
  return out;
}

function markdown(text) {
  const parse = lines => {
    const out = [];
    let i = 0;
    const item = /^(\s*)([-*+]|\d{1,3}[.)]|[a-z][.)])\s+(.*)$/;
    const special = l => /^\s*(#{1,6}\s|>|```|([-*_])(\s*\2){2,}\s*$)/.test(l) || item.test(l);
    while (i < lines.length) {
      const l = lines[i];
      let m;
      if (!l.trim()) i++;
      else if (/^\s*```/.test(l)) {
        const body = [];
        for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) body.push(lines[i]);
        i++; out.push({ t: 'pre', c: [body.join('\n')] });
      } else if ((m = l.match(/^\s*(#{1,6})\s+(.*?)\s*#*\s*$/))) { out.push({ t: 'h' + m[1].length, c: inline(m[2]) }); i++; }
      else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { out.push({ t: 'hr', c: [] }); i++; }
      else if (/^\s*>/.test(l)) {
        const body = [];
        for (; i < lines.length && /^\s*>/.test(lines[i]); i++) body.push(lines[i].replace(/^\s*>\s?/, ''));
        out.push({ t: 'blockquote', c: parse(body) });
      } else if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] || '')) {
        const cells = x => x.trim().replace(/^\||\|$/g, '').split('|').map(c => inline(c.trim()));
        const rows = [{ t: 'tr', c: cells(l).map(c => ({ t: 'th', c })) }];
        for (i += 2; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) rows.push({ t: 'tr', c: cells(lines[i]).map(c => ({ t: 'td', c })) });
        out.push({ t: 'table', c: rows });
      } else if ((m = l.match(item))) {
        const depth = m[1].length, ordered = !/[-*+]/.test(m[2]), items = [], first = parseInt(m[2], 10) || 1;
        while (i < lines.length && (m = lines[i].match(item)) && m[1].length <= depth + 1 && m[1].length >= depth && ordered === !/[-*+]/.test(m[2])) {
          const body = [m[3]], pad = lines[i].length - m[3].length;
          for (i++; i < lines.length; i++) {
            const x = lines[i], ind = x.match(/^\s*/)[0].length;
            if (!x.trim()) { const next = lines.slice(i).find(y => y.trim()); if (next && next.match(/^\s*/)[0].length > depth + 1) { body.push(''); continue; } break; }
            if (ind > depth + 1) body.push(x.slice(Math.min(ind, pad))); else if (!special(x) && lines[i - 1].trim()) body.push(x); else break;
          }
          items.push({ t: 'li', c: parse(body) });
          while (i < lines.length && !lines[i].trim() && (m = (lines.slice(i).find(y => y.trim()) || '').match(item)) && m[1].length <= depth + 1 && m[1].length >= depth) i++;
        }
        out.push({ t: ordered ? 'ol' : 'ul', start: first, c: items });
      } else {
        const body = [l.trim()];
        for (i++; i < lines.length && lines[i].trim() && !special(lines[i]); i++) body.push(lines[i].trim());
        out.push({ t: 'p', c: inline(body.join(' ')) });
      }
    }
    return out;
  };
  return parse(String(text).replace(/\t/g, '    ').split('\n'));
}

/* A list item with a single paragraph reads better without it. */
const tight = b => ({ ...b, c: b.t === 'li' && b.c[0] && b.c[0].t === 'p' ? [...b.c[0].c, ...b.c.slice(1)].map(x => (x.t ? tight(x) : x)) : b.c.map(x => (x.t ? tight(x) : x)) });

/* ───────────── folders of the first version ─────────────
 *
 * Palimpsest, the prototype Screve comes from, kept a text in a folder of a similar shape.
 * It is read into a new text; nothing is written there.
 * read(path) → text or null;  list(dir) → names of the files in it.
 */

/* Its own readers and rules, by the hash of their text. Those the author did not touch are left to ours. */
const OLD_READERS = {'2du4edoav11.tp': 'first', '20nzqrlnf0g.lx': 'language', 'whsspx9y78.o3': 'continuity', '33ufzm9ap2.su': 'science', 'xyajrw3o3y.n2': 'magazine', 'vt083rrhwx.s2': 'mentor'};
const OLD_RULES = 'hm3fyg27yb.mr';
const OLD_LAYERS = { sceneNotes: 'sceneNotes', characters: 'characters', locations: 'locations', timeline: 'events', world: 'world', references: 'world', feedback: 'reports' };
const OLD_STATUS = { fixed: 'fixed', intentional: 'intentional', disagree: 'mistaken' };

async function fromPalimpsest(read, list) {
  const fail = path => Object.assign(new Error('damaged'), { path });
  const json = async (path, or) => { const t = await read(path); if (t == null) return or; try { return JSON.parse(t); } catch { throw fail(path); } };
  const array = async path => { const v = await json(path, []); if (!Array.isArray(v)) throw fail(path); return v; };
  const header = async path => { const t = await read(path); if (t == null) throw fail(path); try { return S.readHeader(t); } catch { throw fail(path); } };
  const take = (make, x) => { const o = make(); for (const k of Object.keys(o)) if (x[k] != null) o[k] = x[k]; return o; };

  const story = await json('story.json', {});
  if (!Array.isArray(story.scenes)) throw fail('story.json');
  const p = S.newProject({ id: `palimpsest-${story.id}`, title: story.title || '', created: story.created || new Date().toISOString() });

  p.scenes = [];
  for (const name of story.scenes) {
    const { meta, body } = await header(`scenes/${name}`);
    const s = take(S.newScene, meta);
    p.scenes.push({ ...s, brk: meta.breakMarker ? `${meta.breakMarker}\n\n` : '', sep: s.heading ? '\n\n' : '', text: body, after: '\n\n', status: S.STATUSES.includes(s.status) ? s.status : '' });
  }
  if (!p.scenes.length) p.scenes = [S.newScene()];
  p.scenes[p.scenes.length - 1].after = '\n';
  S.ensureBreaks(p);
  p.lang = S.guessLanguage(p.scenes.map(s => s.text).join('\n'));
  p.front = `# ${p.title}\n\n${story.author ? `${p.lang === 'pt' ? 'de' : 'by'} ${story.author}\n\n` : ''}`;

  const assets = new Map((await array('layers/assets.json')).map(a => [a.id, { id: a.id, name: a.name, type: a.type }]));
  const files = ids => (ids || []).map(id => assets.get(id)).filter(Boolean);
  p.characters = (await array('layers/characters.json')).map(x => take(S.LAYERS.characters, x));
  p.locations = (await array('layers/locations.json')).map(x => ({ ...take(S.LAYERS.locations, x), files: files(x.imageIds) }));
  p.events = (await array('layers/timeline.json')).sort((a, b) => (a.order || 0) - (b.order || 0)).map(x => take(S.LAYERS.events, x));
  p.world = (await array('layers/world.json')).map(x => take(S.LAYERS.world, x));
  for (const x of await array('layers/references.json')) p.world.push({ ...S.LAYERS.world(), id: x.id, title: x.claim || x.citation || '', source: x.claim ? x.citation || '' : '', link: x.link || '', text: x.notes || '', files: files([x.fileId]) });

  const rules = ((await read('rules.md')) || '').replace(/\r\n?/g, '\n').replace(/\n$/, '');
  if (rules && S.hash(rules) !== OLD_RULES) p.rules = rules;
  const reader = new Map();                                   // old reader → ours
  for (const r of await array('readers.json')) {
    const key = OLD_READERS[S.hash(r.brief || '')];
    if (key) { const ours = p.readers.find(x => x.key === key); ours.question = r.questions || ''; reader.set(r.name, ours); continue; }
    const mine = S.newReader({ id: r.id, name: r.name || '', brief: r.brief || '', question: r.questions || '', notes: !!r.askNotes,
      layers: [...new Set(Object.keys(OLD_LAYERS).filter(k => (r.layers || {})[k]).map(k => OLD_LAYERS[k]))] });
    p.readers.push(mine); reader.set(r.name, mine);
  }

  const notes = await array('notes.json');
  for (const dir of ['feedback', 'inbox']) for (const name of (await list(dir)).filter(n => n.endsWith('.md')).sort()) {
    const { meta, body } = await header(`${dir}/${name}`), a = readAnswer(body), who = reader.get(meta.readerName);
    const run = /^[\w.-]+$/.test(meta.runId || '') ? await json(`runs/${meta.runId}/run.json`, {}) : {};
    const last = p.scenes[run.upToScene - 1];
    const report = { id: meta.id || S.uid(), requestId: '', readerId: who ? who.id : '', readerKey: who ? who.key : '', readerName: meta.readerName || name.replace(/\.md$/, ''), date: meta.date || p.created,
      layers: null, upTo: last && run.upToScene < p.scenes.length ? last.id : '', textHash: '', text: a.text, reaction: meta.authorNotes || '', read: !!meta.status && meta.status !== 'new', broken: a.broken, source: '' };
    p.reports.push(report);
    if (!notes.some(n => n.feedbackId === meta.id)) p.notes.push(...makeNotes(p, a.notes, { report, sceneIds: p.scenes.map(s => s.id) }));
  }
  for (const x of notes) {
    const [n] = makeNotes(p, [{ ...x, scene: p.scenes.findIndex(s => s.id === x.sceneId) + 1 }], { report: { id: x.feedbackId || '', readerName: x.readerName || '' }, sceneIds: p.scenes.map(s => s.id) });
    if (n) p.notes.push({ ...n, id: x.id || n.id, status: OLD_STATUS[x.status] || 'open', comment: x.authorNote || '', created: x.created || n.created });
  }
  return S.normalize(p);
}

Object.assign(S, { fromPalimpsest, NOTE_TYPES, SEVERITIES, DECISIONS, PACK_LAYERS, isOpen, textHash, readerName, readerAbout, readerBrief, defaultRules, buildPack, isPack,
  locate, placeNote, fixRange, readAnswer, newNote, makeNotes, markdown: text => markdown(text).map(tight) });
})(globalThis);

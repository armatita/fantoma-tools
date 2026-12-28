/* Open tests.html in a browser to run these. Every fixture is invented: no real manuscripts here. */
(async () => {
'use strict';
const S = globalThis.Screve, results = [];
const eq = (a, b) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error(`${x}\n   is not\n${y}`); };
const ok = (v, m) => { if (!v) throw new Error(m || 'expected true'); };
const test = async (name, fn) => { try { await fn(); results.push([name, null]); } catch (e) { results.push([name, e]); } };
const load = raw => S.newProject(S.parseText(raw));
const same = raw => eq(S.joinText(load(raw), { file: true }), raw);
const heads = raw => load(raw).scenes.map(s => s.heading);

const EN = '# The Well\n\nby Someone\n\nPROLOGUE\nA field\n\nThe well was dry. Nobody said so.\n#\n“Who dug it?” she asked.\n\nMARA VELL\nThe house\n\nShe slept… badly.\n\nThe End\n';
const PT = '# O Poço\n\npor Alguém\n\nPRÓLOGO\nUm campo\n\nO poço estava seco. Ninguém o disse.\n\n***\n\n— Quem o abriu? — perguntou ela.\n— Não sei.\n\nCapítulo 2\n\nA casa estava fria.\n\n3 de maio de 2072\nLisboa\n\nEla dormiu mal.\n\nFim\n';

await test('import and export give back every character', () => {
  for (const t of [EN, PT, '', '\n', '\n\n\n', 'one line', 'a\n\n\n', '# T\n\nbody only.\n', '#\n', '***\n\n#\n\ntext.', '#\nA\n#\nB',
    '  indented first line.\n\tTabbed.\n', 'PROLOGUE', 'PROLOGUE\n\n\n', 'Act 1\nx.\nAct 2\ny.', '\n\nCapítulo 1\n\n\n\nolá.  \n  \n', 'x.\n#\n#\n#\n', '# A\n# B\n## C\ntexto.\n']) same(t);
});
await test('Windows line endings and a byte order mark survive', () => { same(EN.replace(/\n/g, '\r\n')); same('\uFEFF' + PT); same('\uFEFF' + PT.replace(/\n/g, '\r\n')); });
await test('random texts survive', () => {
  const bits = ['\n', '\n\n', '#', '***', 'PROLOGUE', 'Capítulo 3', 'Uma frase.', '— Olá.', '  ', '\t', 'Casa', 'FIM', '## x', 'May 3rd, 2072', '“Hi,” he said.', '---', '# T'];
  let seed = 7; const rnd = n => (seed = seed * 48271 % 2147483647) % n;
  for (let i = 0; i < 3000; i++) { let t = ''; for (let k = rnd(14); k >= 0; k--) t += bits[rnd(bits.length)] + (rnd(3) ? '\n' : ''); same(t); }
});
await test('English scenes are found', () => { eq(heads(EN), ['PROLOGUE\nA field', '', 'MARA VELL\nThe house']); eq(load(EN).title, 'The Well'); });
await test('Portuguese scenes are found', () => { eq(heads(PT), ['PRÓLOGO\nUm campo', '', 'Capítulo 2', '3 de maio de 2072\nLisboa']); eq(load(PT).title, 'O Poço'); });
await test('Portuguese headings: accents, both spellings, numbers', () => {
  for (const t of ['Ato 1', 'Acto II', 'Capítulo Primeiro', 'CAPÍTULO 4', 'Parte dois', 'Epílogo', 'ÂNGELA', '1.º de janeiro', '12 de Março de 1974', 'Capítulo 1: A chegada']) ok(S.startsScene(t), t);
  for (const t of ['Fim', 'FIM', '— NÃO', 'Parte da casa ardeu', 'Ato contínuo, saiu', 'NÃO!', 'Part of him knew']) ok(!S.startsScene(t), t);
});
await test('the language of a text is guessed', () => { eq(load(EN).lang, 'en'); eq(load(PT).lang, 'pt'); });
await test('a dialogue dash is not a word', () => eq(S.countWords('— Não sei — disse ela.'), 4));
await test('changing the title changes the file, and only that line', () => {
  const p = load(EN); S.setTitle(p, 'Dry $& Well'); eq(S.joinText(p), EN.replace('# The Well', () => '# Dry $& Well'));
});
await test('split then merge keeps every word', () => {
  const p = load(EN), n = S.countWords(S.joinText(p));
  ok(S.sceneOps.split(p, 0, p.scenes[0].text.indexOf('Nobody'))); eq(p.scenes.length, 4);
  eq(p.scenes[1].text, 'Nobody said so.');
  S.sceneOps.merge(p, 0); eq(p.scenes.length, 3); eq(S.countWords(S.joinText(p)), n);
});
await test('split at an edge does nothing', () => { const p = load(EN); eq(S.sceneOps.split(p, 0, 0), null); eq(S.sceneOps.split(p, 0, 9999), null); eq(S.joinText(p), EN); });
await test('moved and added scenes are still separate after a round trip', () => {
  const p = load('One is here.\n\n#\nTwo is here.\n\n#\nThree is here.');
  S.sceneOps.move(p, 0, 1); S.sceneOps.move(p, 2, -1); S.sceneOps.addAfter(p, 1).text = 'New one here.';
  const q = load(S.joinText(p)); eq(q.scenes.map(s => s.text), p.scenes.map(s => s.text));
});
await test('scene ids never change when scenes move', () => { const p = load(EN), id = p.scenes[0].id; S.sceneOps.move(p, 0, 1); eq(p.scenes[1].id, id); });
await test('a deleted scene comes back in its place, with its notes and timeline links', () => {
  const p = load(EN); p.scenes[1].notes = 'secret'; const id = p.scenes[1].id;
  p.events.push({ ...S.LAYERS.events(), sceneIds: [id] });
  const v = S.textState(p); S.sceneOps.remove(p, 1);
  eq(S.compareVersion(p, v).map(x => x.state), ['same', 'gone', 'same']);
  S.restoreScene(p, v, id); eq(p.scenes[1].id, id); eq(p.scenes[1].notes, 'secret'); eq(p.events[0].sceneIds, [id]); eq(S.joinText(p), EN);
});
await test('restoring a changed scene keeps the notes of today', () => {
  const p = load(EN), v = S.textState(p); p.scenes[0].text = 'gone'; p.scenes[0].notes = 'today';
  S.restoreScene(p, v, p.scenes[0].id); eq(S.joinText(p), EN); eq(p.scenes[0].notes, 'today');
});
await test('restoring everything gives back the file', () => { const p = load(EN), v = S.textState(p); S.sceneOps.remove(p, 0); S.sceneOps.merge(p, 0); S.setTitle(p, 'x'); S.restoreAll(p, v); eq(S.joinText(p), EN); });
await test('deleting the only scene leaves an empty one', () => { const p = S.newProject(); S.sceneOps.remove(p, 0); eq(p.scenes.length, 1); });
await test('old automatic versions are thinned to one a day, others never', () => {
  const now = Date.parse('2027-02-01T12:00:00Z'), v = (id, at, reason = 'auto') => ({ id, at, reason });
  eq(S.versionsToDrop([v('a', '2027-01-02T09:00:00Z'), v('b', '2027-01-02T10:00:00Z'), v('c', '2027-01-02T08:00:00Z', 'manual'), v('d', '2027-01-31T09:00:00Z'), v('e', '2027-01-31T09:10:00Z')], now), ['a']);
});
await test('a chapter followed by a date or a scene number is one heading', () => {
  const src = 'Capítulo 1\n\nEra uma vez.\n\nCapítulo 2\n\n12 de março de 1987\n\nChoveu.\n\nAto 3\n\nCena 1\n\nParou.\n\nCapítulo 4\n\nCapítulo 5\n\nEpílogo\n\nNada.\n';
  const p = load(src); eq(S.joinText(p), src);
  eq(p.scenes.map(s => s.heading), ['Capítulo 1', 'Capítulo 2\n\n12 de março de 1987', 'Ato 3\n\nCena 1', 'Capítulo 4', 'Capítulo 5', 'Epílogo']);
});
await test('a comparison rebuilds both texts', () => {
  for (const [a, b] of [[EN, PT], ['', 'x'], ['x', ''], ['a b c\nd\n', 'a x c\nd\ne'], [EN, EN]]) {
    const d = S.diff(a, b); eq(d.filter(x => x[0] !== 'add').map(x => x[1]).join(''), a); eq(d.filter(x => x[0] !== 'del').map(x => x[1]).join(''), b);
  }
  eq(S.diff('a b c', 'a x c'), [['same', 'a '], ['del', 'b'], ['add', 'x'], ['same', ' c']]);
});
await test('a folder gives back the same project', async () => {
  const p = load(PT); p.characters.push({ ...S.LAYERS.characters(), name: 'Mara' }); p.scenes[0].text = '---\nlooks like a header\n---\n'; p.eol = '\r\n';
  p.locations.push({ ...S.LAYERS.locations(), files: [{ id: 'f1', name: 'map.PNG', type: 'image/png' }] });
  const files = S.toFolder(p), q = await S.fromFolder(async x => files.get(x) ?? null);
  eq(S.signature(q), S.signature(p)); eq([...S.toFolder(q)], [...files]); eq(S.assetPath(S.attached(q)[0]), 'assets/f1.png');
});
await test('a folder with a missing or damaged file is refused', async () => {
  const files = S.toFolder(load(EN)), name = [...files.keys()][1];
  for (const spoil of [f => f.delete(name), f => f.set(name, 'no header'), f => f.set('layers/world.json', '{')]) {
    const f = new Map(files); spoil(f); let e = null; try { await S.fromFolder(async x => f.get(x) ?? null); } catch (x) { e = x; } ok(e && e.path);
  }
});
await test('a project from elsewhere is checked', () => {
  for (const x of [null, {}, { format: 'screve' }, { ...S.newProject(), version: 99 }]) { let e; try { S.normalize(x); } catch (y) { e = y; } ok(e); }
  const s = S.newScene(), p = S.normalize({ ...S.newProject(), scenes: [s, { ...s }] }); ok(p.scenes[0].id !== p.scenes[1].id);
});
const STORY = 'Capítulo 1\n\nEla disse: “Não haviam pegadas — nenhuma…” e saiu.\nO mar subia.\n\nCapítulo 2\n\nO barco voltou vazio. O mar subia.\n';
const withReview = () => {
  const p = load(STORY); p.characters.push({ ...S.LAYERS.characters(), name: 'Inês', notes: 'SEGREDO' });
  p.requests.push({ id: 'req-000001', readerId: 'first', readerKey: 'first', readerName: 'Primeiro leitor', date: '2027-01-02T10:00:00Z', upTo: '', layers: [], sceneIds: p.scenes.map(s => s.id), file: { id: 'b1', name: 'req-000001.md', type: 'text/markdown', request: true } });
  p.reports.push({ id: 'r1', requestId: '', readerKey: 'first', readerName: 'Primeiro leitor', date: '2027-01-02T11:00:00Z', layers: [], text: '# Olá\n\ntexto', reaction: 'ora', read: false });
  p.reports.push({ ...p.reports[0], id: 'r2', text: 'outro' });
  p.notes.push(S.newNote({ reportId: 'r1', sceneId: p.scenes[0].id, quote: 'O mar subia', problem: 'x', status: 'intentional', comment: 'porque sim' }));
  return p;
};
await test('quotations are found despite quotes, dashes, dots and spaces', () => {
  const text = load(STORY).scenes[0].text;
  for (const q of ['"Não haviam pegadas - nenhuma..."', '«Não haviam\npegadas – nenhuma…»', '...haviam pegadas...', 'Ela disse ... e saiu']) { const r = S.locate(text, q); ok(r, q); }
  const r = S.locate(text, 'haviam pegadas'); eq(text.slice(r.at, r.end), 'haviam pegadas');
  eq(S.locate(text, 'havia pegadas'), null); eq(S.locate('a mar b mar c', 'mar'), null); eq(S.locate(text, ''), null);
});
await test('an answer gives its report and its notes, fenced or not', () => {
  const j = '[{"scene":1,"quote":"haviam pegadas","type":"language","problem":"plural [sic] ]","replace":"haviam","with":"havia"}]';
  for (const raw of ['Pedido: req-000001\n\n## O essencial\n\nBom.\n\n```json\n' + j + '\n```\n', '**Request:** `req-000001`\r\n\r\n## O essencial\r\n\r\nBom.\r\n\r\njson\r\n' + j, 'Pedido: req-000001\n## O essencial\n\nBom.\n\n```json\n{"notes": ' + j.replace('}]', '},]') + '}\n```']) {
    const a = S.readAnswer(raw); eq([a.requestId, a.notes.length, a.broken, a.text], ['req-000001', 1, false, '## O essencial\n\nBom.']);
  }
  const bad = S.readAnswer('Texto.\n\n```json\n[{"quote": "x", "problem": oops}]\n```'); ok(bad.broken); ok(bad.text.includes('oops')); eq(bad.notes, []);
  const old = S.readAnswer('---\n{\n  "readerName": "Line editor"\n}\n---\nRun ID: `2026-x`\n\n# Line edit\n'); eq([old.name, old.text], ['Line editor', '# Line edit']);
  eq(S.readAnswer('Só [um] relatório [{sem} notas].').broken, false);
});
await test('notes are checked against the text', () => {
  const p = load(STORY), ids = p.scenes.map(s => s.id), mk = x => S.makeNotes(p, [{ problem: 'p', ...x }], { report: { id: 'r', readerName: 'R' }, sceneIds: ids, pack: 'antes dizia isto aqui' })[0];
  eq(mk({ scene: 2, quote: 'O mar subia.' }).sceneId, ids[1]); eq(mk({ scene: 1, quote: 'O barco voltou' }).sceneId, ids[1]);
  eq(mk({ scene: 1, quote: 'antes dizia isto' }).missing, 'changed'); eq(mk({ scene: 1, quote: 'nunca existiu isto' }).missing, 'never');
  const f = mk({ scene: 1, quote: 'Não haviam pegadas', replace: 'haviam', with: 'havia', type: 'LANGUAGE', severity: 'x' }), t = p.scenes[0].text, r = S.fixRange(t, f);
  eq([t.slice(r.at, r.end), f.type, f.severity], ['haviam', 'language', 'medium']);
  const long = mk({ quote: 'O mar subia', replace: 'O mar subia', with: 'Lá fora, o mar crescia sem que ninguém o visse' }); eq([long.with, long.rewrite], ['', true]);
  eq(S.makeNotes(p, [{ quote: 'x', problem: { a: 1 } }], { report: { id: 'r' } }), []);
});
await test('a reader receives only its layers', () => {
  const p = withReview(), o = { id: 'req-9', lang: 'pt', upTo: '', question: '' }, [first, language, cont, , , mentor] = p.readers;
  const a = S.buildPack(p, first, o); ok(!a.includes('SEGREDO')); ok(a.includes('[Cena 2]')); ok(a.includes('Pedido: req-9')); ok(S.isPack(a));
  ok(S.buildPack(p, cont, o).includes('SEGREDO'));
  const cut = S.buildPack(p, first, { ...o, upTo: p.scenes[0].id, question: 'E o barco?' }); ok(!cut.includes('voltou vazio')); ok(cut.includes('E o barco?')); ok(cut.includes('Para onde vai'));
  const m = S.buildPack(p, mentor, o); ok(m.includes('porque sim')); ok(m.includes('outro'));
  ok(S.buildPack(p, language, o).includes('português europeu')); p.lang = 'en'; ok(S.buildPack(p, language, { ...o, lang: 'en' }).includes("author's first language is Portuguese"));
  p.scenes[1].status = 'planned'; ok(!S.buildPack(p, first, o).includes('voltou vazio'));
});
await test('every reader has its texts in both languages', () => {
  const shape = v => (v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, shape(v[k])])) : (String(v).match(/\{\w+\}/g) || []).sort().join());
  eq(shape(globalThis.ScreveReaders.pt), shape(globalThis.ScreveReaders.en));
});
await test('a folder of the first version opens as a new text', async () => {
  const head = (meta, body) => `---\n${JSON.stringify(meta, null, 2)}\n---\n${body}\n`, js = x => JSON.stringify(x);
  const files = { 'story.json': js({ format: 'palimpsest-folder', version: 1, id: 'v1', title: 'O farol', author: 'Ninguém', scenes: ['01.md', '02.md', '03.md'] }),
    'scenes/01.md': head({ id: 's1', heading: 'Prólogo', breakMarker: '', status: '', notes: 'n', povId: 'c1' }, 'O mar subia devagar.\n\nNão haviam barcos.'),
    'scenes/02.md': head({ id: 's2', heading: '', breakMarker: '#', status: 'outro' }, 'A Rita abriu a porta.'), 'scenes/03.md': head({ id: 's3', heading: 'O fim da rua' }, 'Acabou.'),
    'layers/characters.json': js([{ id: 'c1', name: 'Rita' }]), 'layers/timeline.json': js([{ id: 'e2', order: 20, title: 'b' }, { id: 'e1', order: 10, title: 'a', sceneIds: ['s1'] }]),
    'layers/locations.json': js([{ id: 'l1', name: 'Farol', imageIds: ['a1'] }]), 'layers/assets.json': js([{ id: 'a1', name: 'f.png', type: 'image/png', file: 'assets/a1.png' }]),
    'layers/references.json': js([{ id: 'r1', citation: 'Livro', claim: 'Marés', link: 'http://x' }]), 'readers.json': js([{ id: 'x1', name: 'Faroleiro', brief: 'Sabe de faróis.', layers: { story: true, timeline: true, feedback: true }, askNotes: true }]),
    'runs/run-1/run.json': js({ upToScene: 2 }), 'feedback/a.md': head({ id: 'f1', runId: 'run-1', readerName: 'Faroleiro', date: '2026-12-01T10:00:00Z', status: 'read', authorNotes: 'sim' }, 'Run ID: `run-1`\n\n# Olá'),
    'notes.json': js([{ id: 'n1', sceneId: 's1', feedbackId: 'f1', quote: 'Não haviam barcos', kind: 'language', severity: 'high', problem: 'p', correction: 'Não havia', status: 'disagree', authorNote: 'c' }, { id: 'n2', feedbackId: 'f1', quote: 'nunca existiu', problem: 'q' }]) };
  const read = async x => files[x] ?? null, list = async d => Object.keys(files).filter(k => k.startsWith(d + '/')).map(k => k.slice(d.length + 1)), p = await S.fromPalimpsest(read, list);
  eq(p.scenes.map(s => s.text), ['O mar subia devagar.\n\nNão haviam barcos.', 'A Rita abriu a porta.', 'Acabou.']); eq([p.scenes[0].notes, p.scenes[1].status, p.lang], ['n', '', 'pt']);
  const back = S.parseText(S.joinText(p)); eq(back.scenes.map(s => [s.heading, s.text]), p.scenes.map(s => [s.heading, s.text]));
  eq([p.events.map(e => e.id), p.locations[0].files[0].id, p.world[0].title, p.world[0].source], [['e1', 'e2'], 'a1', 'Marés', 'Livro']);
  eq([p.readers.length, p.readers[6].layers, p.readers[6].notes], [7, ['events', 'reports'], true]);
  eq(p.reports.map(x => [x.text, x.readerId, x.upTo, x.reaction, x.read]), [['# Olá', 'x1', 's2', 'sim', true]]);
  eq(p.notes.map(n => [n.id, n.reportId, n.sceneId, n.status, n.missing, n.with]), [['n1', 'f1', 's1', 'mistaken', '', 'Não havia'], ['n2', 'f1', '', 'open', 'never', '']]);
  files['scenes/02.md'] = 'estragado'; let bad = ''; try { await S.fromPalimpsest(read, list); } catch (e) { bad = e.path; } eq(bad, 'scenes/02.md');
});
await test('reports are read as plain blocks', () => {
  const show = b => (typeof b === 'string' ? b : `<${b.t}>${b.c.map(show).join('')}</${b.t}>`), md = x => S.markdown(x).map(show).join('');
  eq(md('# A *b*\n\num\ndois **três**\n\n- x\n  - y\n- z\n\n---\n> q'), '<h1>A <em>b</em></h1><p>um dois <strong>três</strong></p><ul><li>x<ul><li>y</li></ul></li><li>z</li></ul><hr></hr><blockquote><p>q</p></blockquote>');
  eq(md('1. a\n\n2. b\n   c\n\nfim <b>x</b> [l](http://x)'), '<ol><li>a</li><li>b c</li></ol><p>fim <b>x</b> l</p>');
  eq(md('| a | b |\n|---|---|\n| 1 | 2 |'), '<table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2</td></tr></table>');
  for (const x of ['', '```', '-', '- ', '> ', '1)', '*', '**', '  - a\n- b\n    - c\n\n\n- d']) md(x);
});
await test('a folder keeps readers, reports and notes, and an older one still opens', async () => {
  const p = withReview(), files = S.toFolder(p), q = await S.fromFolder(async x => files.get(x) ?? null);
  eq([...S.toFolder(q)], [...files]); eq(files.get('reports/2027-01-02-primeiro-leitor.md'), '# Olá\n\ntexto\n'); ok(files.has('reports/2027-01-02-primeiro-leitor-2.md'));
  eq(S.attached(p).map(S.assetPath), ['requests/req-000001.md']); p.requests[0].file.done = true; eq(S.attached(p).map(S.assetPath), ['requests/answered/req-000001.md']);
  const old = new Map([...files].filter(([k]) => !/^(review|reports)\//.test(k))); old.set('story.json', old.get('story.json').replace('"version": 2', '"version": 1'));
  const o = await S.fromFolder(async x => old.get(x) ?? null); eq([o.readers.length, o.reports, o.version], [6, [], 2]);
});
await test('both interface languages have the same words', () => {
  const { pt, en } = globalThis.ScreveText; eq(Object.keys(pt).sort(), Object.keys(en).sort());
  const holes = s => (s.match(/\{\w+\}/g) || []).sort();
  for (const k of Object.keys(pt)) eq([k, holes(pt[k])], [k, holes(en[k])]);
});

const bad = results.filter(r => r[1]);
document.getElementById('sum').textContent = `${results.length - bad.length} of ${results.length} pass`;
document.getElementById('sum').className = bad.length ? 'bad' : 'ok';
for (const [name, e] of results) {
  const d = document.createElement('div'); d.className = e ? 'bad' : 'ok'; d.textContent = (e ? '✗ ' : '✓ ') + name;
  document.getElementById('out').append(d);
  if (e) { const pre = document.createElement('pre'); pre.textContent = e.stack || e.message; d.append(pre); }
}
globalThis.testResults = { total: results.length, failed: bad.map(([n, e]) => [n, e.message.slice(0, 400)]) };
})();

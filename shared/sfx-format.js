/* Fantoma Tools — the buzzer sound format, in one place.
 *
 * THE CONTRACT is fantoma/docs/sound-format.md: a sound is an array of
 * { freq_hz, ms } steps, freq 0 = a rest, at most 255 steps. The arcade
 * reads exports with fantoma/cpp/refactor/tools/build_sounds.py, which
 * finds the `static const SoundStep ...[] = { ... \n};` array and the
 * `{ f, ms },` pairs inside it. Everything else in the file is ignored.
 *
 * So the text written here is exactly what SFX Forge has always written,
 * plus ONE comment line before the array:
 *
 *   /* sfxlab:1 {...json...} *\/
 *
 * That line carries the editable source (the parameters, not just the
 * steps), so a tool can open its own export and carry on editing. The
 * arcade never sees it. The tag names the tool that wrote it -- `sfxlab`
 * or `composer` -- so each one only trusts its own settings, and treats
 * the other's file as plain steps. Any "*\/" inside the JSON is written "*\\/", which
 * JSON reads back as the same text.
 *
 * Plain script (no modules), like the rest of shared/. Also loads in Node
 * for the tests: `require('./sfx-format.js')`.
 */
(function (global) {
  'use strict';

  var MAX_STEPS = 255;     // SoundFx.count is a uint8_t
  var MAX_U16 = 65535;

  var ARRAY = /static const SoundStep\s+(\w+)\[\]\s*=\s*\{([\s\S]*?)\n\};/;
  var STEP = /\{\s*(\d+)\s*,\s*(\d+)\s*\}\s*,/g;
  var SOURCE = /\/\* (sfxlab|composer):(\d+) (\{.*\}) \*\//;

  function sanitizeName(n) {
    var s = String(n || '').trim().replace(/[^a-zA-Z0-9_]/g, '_').replace(/^(\d)/, '_$1');
    return s || 'my_sound';
  }

  /* Join neighbouring steps of the same frequency. A sound effect never
   * means "strike this note twice" -- music will need a gap for that. */
  function mergeSteps(steps) {
    var out = [];
    for (var i = 0; i < steps.length; i++) {
      var s = steps[i];
      if (!(s.ms > 0)) continue;
      var last = out[out.length - 1];
      if (last && last.f === s.f) last.ms += s.ms;
      else out.push({ f: s.f, ms: s.ms });
    }
    // A single step longer than 65535 ms will not fit uint16_t: split it.
    var fit = [];
    out.forEach(function (s) {
      var left = s.ms;
      while (left > MAX_U16) { fit.push({ f: s.f, ms: MAX_U16 }); left -= MAX_U16; }
      fit.push({ f: s.f, ms: left });
    });
    return fit;
  }

  function totalMs(steps) {
    var t = 0;
    for (var i = 0; i < steps.length; i++) t += steps[i].ms;
    return t;
  }

  /* opts: { comment: extra words for the first line, source: object,
   *         sourceTag: 'sfxlab' (default) or 'composer',
   *         priority: the registry line's number (build_sounds.py sets the
   *         real one, so 1 is fine) } */
  function exportHeader(name, steps, opts) {
    opts = opts || {};
    name = sanitizeName(name);
    var total = totalMs(steps);
    var stepsVar = 'sfx_' + name + '_steps';
    var head = '/* SFX "' + name + '" — ' + total + ' ms total, ' + steps.length + ' steps.'
      + (opts.comment ? ' ' + String(opts.comment).replace(/\*\//g, '* /') : '') + ' */';
    var lines = [head];
    if (opts.source) {
      var json = JSON.stringify(opts.source).replace(/\*\//g, '*\\/');
      lines.push('/* ' + (opts.sourceTag || 'sfxlab') + ':1 ' + json + ' */');
    }
    lines.push('static const SoundStep ' + stepsVar + '[] = {');
    steps.forEach(function (s) { lines.push('    { ' + s.f + ', ' + s.ms + ' },'); });
    lines.push('};');
    lines.push('');
    lines.push('/* SFX_' + name.toUpperCase() + ' */ { ' + stepsVar + ', ' + steps.length + ', '
      + (opts.priority == null ? 1 : opts.priority) + ' },   /* steps, count, priority */');
    lines.push('');
    return lines.join('\n');
  }

  /* Read an SFX Forge / SFX Lab export. Returns
   *   { name, steps: [{f, ms}], source: object|null, sourceTag: string|null }
   * or throws with a message a person can act on. `fallbackName` is used
   * when the array name does not follow sfx_NAME_steps. */
  function parseHeader(text, fallbackName) {
    var m = ARRAY.exec(String(text));
    if (!m) throw new Error('no SoundStep array found');
    var steps = [];
    var s;
    STEP.lastIndex = 0;
    while ((s = STEP.exec(m[2]))) steps.push({ f: +s[1], ms: +s[2] });
    if (!steps.length) throw new Error('the SoundStep array is empty');
    var nm = /^sfx_(\w+)_steps$/.exec(m[1]);
    var name = nm ? nm[1] : sanitizeName(fallbackName || m[1]);
    var source = null, tag = null;
    var src = SOURCE.exec(String(text));
    if (src) {
      try { source = JSON.parse(src[3]); tag = src[1]; } catch (e) { source = null; }
    }
    return { name: name, steps: steps, source: source, sourceTag: tag };
  }

  var api = {
    MAX_STEPS: MAX_STEPS,
    sanitizeName: sanitizeName,
    mergeSteps: mergeSteps,
    totalMs: totalMs,
    exportHeader: exportHeader,
    parseHeader: parseHeader
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.SfxFormat = api;
}(typeof window !== 'undefined' ? window : this));

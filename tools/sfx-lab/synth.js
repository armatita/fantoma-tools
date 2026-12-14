/* SFX Lab — the synth: parameters in, { f, ms } steps out.
 *
 * A buzzer has one voice and one control: the frequency, ms by ms. So every
 * sound here is a PITCH OVER TIME, built in three layers:
 *
 *   1. a BASE: either a shape (start pitch -> end pitch along a curve, with
 *      an optional jump) or the steps of an imported sound;
 *   2. MODIFIERS, in this order: range (widen or squeeze the pitch range
 *      around its middle), shift, arpeggio, vibrato, jitter, chop;
 *   3. REPEATS (each one shifted), then REVERSE, then SNAP to a scale.
 *
 * It is sampled every `resMs` ms and neighbouring equal pitches are merged,
 * so a fine resolution costs steps only where the pitch is moving. The
 * arcade has 255 steps per sound; the page shows how many are used.
 *
 * Pitch is worked in MIDI numbers (69 = A4 = 440 Hz, 12 per octave) so that
 * every modifier is musical: +12 is one octave whatever the base.
 *
 * Deterministic: jitter and the random sound types use `seed`, so the same
 * parameters always give the same steps (and the same export).
 *
 * Plain script; loads in Node for the tests.
 */
(function (global) {
  'use strict';

  var Fmt = (typeof module !== 'undefined' && module.exports)
    ? require('../../shared/sfx-format.js') : global.SfxFormat;

  var HZ_MIN = 30, HZ_MAX = 12000;
  var QUIET_HZ = 200;          // below this the buzzer is barely heard
  var TOL = 0.1;               // semitones: smaller moves are merged

  /* ---- the parameters: one table drives the UI, clamping and mutation ---- */
  // log: slider moves in ratio, not in steps. mut: how far Mutate may move it
  // (fraction of the range; for log params, octaves).
  var PARAMS = [
    { k: 'startHz',     g: 'shape',  label: 'Start',         min: 30,  max: 8000, log: true, unit: 'Hz', def: 880, mut: 0.35 },
    { k: 'endHz',       g: 'shape',  label: 'End',           min: 30,  max: 8000, log: true, unit: 'Hz', def: 440, mut: 0.35 },
    { k: 'bend',        g: 'shape',  label: 'Curve',         min: -1,  max: 1,    step: 0.01, def: 0, mut: 0.2,
      hint: '− slow start, + fast start' },
    { k: 'jumpSemi',    g: 'shape',  label: 'Jump',          min: -24, max: 24,   step: 1, unit: 'st', def: 0, mut: 0.1 },
    { k: 'jumpAt',      g: 'shape',  label: 'Jump at',       min: 0,   max: 1,    step: 0.01, def: 0.5, mut: 0.15, pct: true },

    { k: 'lengthMs',    g: 'time',   label: 'Length',        min: 4,   max: 30000, log: true, unit: 'ms', def: 300, mut: 0.3 },
    { k: 'resMs',       g: 'time',   label: 'Step size',     min: 1,   max: 60,   step: 1, unit: 'ms', def: 8, mut: 0,
      hint: 'finer = smoother, more steps' },

    { k: 'shiftSemi',   g: 'pitch',  label: 'Shift',         min: -36, max: 36,   step: 0.1, unit: 'st', def: 0, mut: 0.06 },
    { k: 'range',       g: 'pitch',  label: 'Range',         min: 0,   max: 3,    step: 0.01, unit: '×', def: 1, mut: 0.08,
      hint: 'squeeze or widen around the middle' },

    { k: 'arp1',        g: 'motion', label: 'Arp +',         min: -24, max: 24,   step: 1, unit: 'st', def: 0, mut: 0 },
    { k: 'arp2',        g: 'motion', label: 'Arp ++',        min: -24, max: 24,   step: 1, unit: 'st', def: 0, mut: 0 },
    { k: 'arpMs',       g: 'motion', label: 'Arp speed',     min: 5,   max: 250,  step: 1, unit: 'ms', def: 50, mut: 0.1 },
    { k: 'vibDepth',    g: 'motion', label: 'Vibrato',       min: 0,   max: 12,   step: 0.1, unit: 'st', def: 0, mut: 0.05 },
    { k: 'vibRate',     g: 'motion', label: 'Vibrato rate',  min: 0.5, max: 40,   step: 0.1, unit: 'Hz', def: 8, mut: 0.15 },

    { k: 'jitter',      g: 'grit',   label: 'Jitter',        min: 0,   max: 24,   step: 0.1, unit: 'st', def: 0, mut: 0.05,
      hint: 'random pitch: noise, on a buzzer' },
    { k: 'jitterMs',    g: 'grit',   label: 'Jitter hold',   min: 1,   max: 60,   step: 1, unit: 'ms', def: 8, mut: 0.1 },
    { k: 'chopMs',      g: 'grit',   label: 'Chop',          min: 0,   max: 400,  step: 1, unit: 'ms', def: 0, mut: 0,
      hint: 'on/off every N ms; 0 = off' },
    { k: 'chopOn',      g: 'grit',   label: 'Chop on',       min: 0.05,max: 0.95, step: 0.01, def: 0.5, mut: 0.1, pct: true },
    { k: 'duty',        g: 'grit',   label: 'Duty',          min: 5,   max: 50,   step: 1, unit: '%', def: 50, mut: 0,
      hint: 'softer, thinner below 50' },

    { k: 'repeats',     g: 'repeat', label: 'Repeats',       min: 1,   max: 8,    step: 1, def: 1, mut: 0 },
    { k: 'repeatGap',   g: 'repeat', label: 'Gap',           min: 0,   max: 500,  step: 1, unit: 'ms', def: 0, mut: 0.1 },
    { k: 'repeatShift', g: 'repeat', label: 'Each repeat',   min: -12, max: 12,   step: 1, unit: 'st', def: 0, mut: 0 }
  ];
  var BY_KEY = {};
  PARAMS.forEach(function (p) { BY_KEY[p.k] = p; });

  var SCALES = {
    off: null,
    chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    major: [0, 2, 4, 5, 7, 9, 11],
    minor: [0, 2, 3, 5, 7, 8, 10],
    pentatonic: [0, 2, 4, 7, 9],
    'minor pent.': [0, 3, 5, 7, 10]
  };

  function defaults() {
    var p = { v: 1, base: 'shape', src: null, srcName: '', type: '', reverse: false,
              snap: 'off', root: 0, seed: 1 };
    PARAMS.forEach(function (d) { p[d.k] = d.def; });
    return p;
  }

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  /* Fill in anything missing and pull everything into range. */
  function normalize(p) {
    var d = defaults();
    var out = {};
    for (var k in d) out[k] = (p && p[k] !== undefined) ? p[k] : d[k];
    PARAMS.forEach(function (def) {
      var v = Number(out[def.k]);
      if (!isFinite(v)) v = def.def;
      out[def.k] = clamp(v, def.min, def.max);
    });
    out.base = out.base === 'steps' && Array.isArray(out.src) && out.src.length ? 'steps' : 'shape';
    if (out.base === 'shape') out.src = null;
    if (!SCALES.hasOwnProperty(out.snap)) out.snap = 'off';
    out.root = clamp(Math.round(Number(out.root) || 0), 0, 11);
    out.seed = (Number(out.seed) >>> 0) || 1;
    out.reverse = !!out.reverse;
    return out;
  }

  function hzToMidi(f) { return 69 + 12 * Math.log2(f / 440); }
  function midiToHz(m) { return 440 * Math.pow(2, (m - 69) / 12); }

  /* A hash, not a stream: value number `i` of seed `s`, in [-1, 1). The same
   * moment always gets the same random pitch, however it is sampled. */
  function hashRand(s, i) {
    var h = (s ^ Math.imul(i + 1, 0x9E3779B1)) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x85EBCA6B) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 0xC2B2AE35) >>> 0;
    h = (h ^ (h >>> 16)) >>> 0;
    return h / 2147483648 - 1;
  }

  function rng(seed) {             // mulberry32, for the sound types
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* The source steps of an imported base, as [boundary ms, midi|null] once
   * stretched to length L: each starts where the one before ends, rounded
   * to the ms, so a stretched sound still lands its notes exactly. */
  function srcTotal(src) { var t = 0; src.forEach(function (s) { t += s[1]; }); return t; }
  function srcSegments(src, L) {
    var total = srcTotal(src) || 1, acc = 0, out = [];
    src.forEach(function (s) {
      out.push({ t: Math.round(acc * L / total), m: s[0] > 0 ? hzToMidi(s[0]) : null });
      acc += s[1];
    });
    return out;
  }

  /* One pass of the sound: [{ t, m (midi or null), ms }], one per sample.
   * Samples fall every `resMs` ms, and also at every step boundary of an
   * imported base. */
  function renderOnce(p) {
    var L = Math.max(1, Math.round(p.lengthMs));
    var res = Math.max(1, Math.round(p.resMs));
    var i, t, m;
    var times = [];
    for (t = 0; t < L; t += res) times.push(t);
    var segs = null;
    if (p.base === 'steps') {
      segs = srcSegments(p.src, L);
      segs.forEach(function (s) { if (s.t < L) times.push(s.t); });
      times.sort(function (a, b) { return a - b; });
      times = times.filter(function (v, j) { return j === 0 || v !== times[j - 1]; });
    }
    var m0 = hzToMidi(p.startHz), m1 = hzToMidi(p.endHz);
    var e = Math.pow(2, -p.bend * 2);          // +1 -> x^0.25, -1 -> x^4
    var ticks = [], seg = 0;
    var lo = Infinity, hi = -Infinity;
    for (i = 0; i < times.length; i++) {
      t = times[i];
      if (segs) {
        while (seg + 1 < segs.length && segs[seg + 1].t <= t) seg++;
        m = segs[seg].m;
      } else {
        var x = t / L;
        m = m0 + (m1 - m0) * Math.pow(x, e);
        if (p.jumpSemi && x >= p.jumpAt) m += p.jumpSemi;
      }
      ticks.push({ t: t, m: m, seg: segs ? seg : 0, ms: (i + 1 < times.length ? times[i + 1] : L) - t });
      if (m !== null) { if (m < lo) lo = m; if (m > hi) hi = m; }
    }
    var mid = isFinite(lo) ? (lo + hi) / 2 : 69;
    var arp = [0, p.arp1, p.arp2];
    var arpN = p.arp2 ? 3 : p.arp1 ? 2 : 0;

    for (i = 0; i < ticks.length; i++) {
      var k = ticks[i];
      if (k.m === null) continue;
      t = k.t;
      m = mid + (k.m - mid) * p.range + p.shiftSemi;
      if (arpN) m += arp[Math.floor(t / p.arpMs) % arpN];
      if (p.vibDepth) m += p.vibDepth * Math.sin(2 * Math.PI * p.vibRate * t / 1000);
      if (p.jitter) m += p.jitter * hashRand(p.seed, Math.floor(t / p.jitterMs));
      if (p.chopMs > 0 && (t % p.chopMs) >= p.chopOn * p.chopMs) m = null;
      k.m = m;
    }
    return ticks;
  }

  function snapMidi(m, scale, root) {
    var r = Math.round(m);
    for (var d = 0; d <= 6; d++) {
      var cands = d ? [r - d, r + d] : [r];
      // prefer the one nearer the unrounded pitch
      cands.sort(function (a, b) { return Math.abs(a - m) - Math.abs(b - m); });
      for (var c = 0; c < cands.length; c++) {
        var pc = (((cands[c] - root) % 12) + 12) % 12;
        if (scale.indexOf(pc) >= 0) return cands[c];
      }
    }
    return r;
  }

  /* The whole sound, as merged { f, ms } steps ready to export. */
  function render(pIn) {
    var p = normalize(pIn);
    var once = renderOnce(p);
    var seq = [], r, i;
    for (r = 0; r < p.repeats; r++) {
      var sh = r * p.repeatShift;
      for (i = 0; i < once.length; i++) {
        seq.push({ m: once[i].m === null ? null : once[i].m + sh, ms: once[i].ms,
                   seg: r * 100000 + once[i].seg });
      }
      if (p.repeatGap && r < p.repeats - 1) seq.push({ m: null, ms: Math.round(p.repeatGap), seg: -1 });
    }
    if (p.reverse) seq.reverse();
    // Changes smaller than TOL semitones are not worth a step: a slow slide
    // under jitter would otherwise spend the budget on 1 Hz moves. Only
    // inside one source step, so an import with every modifier at rest
    // still comes back exactly.
    var scale = SCALES[p.snap];
    var runs = [];
    seq.forEach(function (s) {
      var m = s.m === null ? null : scale ? snapMidi(s.m, scale, p.root) : s.m;
      var last = runs[runs.length - 1];
      if (last && m !== null && last.m !== null && last.seg === s.seg && Math.abs(m - last.m) < TOL) {
        last.ms += s.ms;
        return;
      }
      runs.push({ m: m, seg: s.seg, ms: s.ms });
    });
    var steps = runs.map(function (s) {
      if (s.m === null) return { f: 0, ms: s.ms };
      return { f: Math.round(clamp(midiToHz(s.m), HZ_MIN, HZ_MAX)), ms: s.ms };
    });
    // A shape's trailing rest (from chop) is silence the game would wait
    // through: drop it. An imported sound keeps its own -- music ends on a
    // rest so that the loop lands on the beat.
    if (p.base === 'shape')
      while (steps.length > 1 && steps[steps.length - 1].f === 0) steps.pop();
    return Fmt.mergeSteps(steps);
  }

  /* What the page shows under the picture. */
  function stats(steps) {
    var total = 0, sounding = 0, quiet = 0, lo = Infinity, hi = 0;
    steps.forEach(function (s) {
      total += s.ms;
      if (s.f > 0) {
        sounding += s.ms;
        if (s.f < QUIET_HZ) quiet += s.ms;
        if (s.f < lo) lo = s.f;
        if (s.f > hi) hi = s.f;
      }
    });
    return { count: steps.length, total: total, sounding: sounding,
             quietFrac: sounding ? quiet / sounding : 0,
             lo: isFinite(lo) ? lo : 0, hi: hi };
  }

  /* An imported sound becomes a base the modifiers can work on. With every
   * modifier at rest it renders back to exactly the steps it came from. */
  function fromSteps(steps, name) {
    var p = defaults();
    p.base = 'steps';
    p.src = steps.map(function (s) { return [s.f, s.ms]; });
    p.srcName = name || '';
    p.lengthMs = clamp(srcTotal(p.src), BY_KEY.lengthMs.min, BY_KEY.lengthMs.max);
    return normalize(p);
  }

  /* ---- sound types ------------------------------------------------------
   * Each draws a fresh sound of its kind. Pitches are placed in the GAME'S
   * range: at(0) is its lowest, at(1) its highest, so the same "jump" comes
   * out low and dark in one game and bright in another. */
  function between(r, a, b) { return a + (b - a) * r(); }
  function pick(r, arr) { return arr[Math.floor(r() * arr.length)]; }

  var TYPES = {
    coin: { label: 'Coin', make: function (r, at, p) {
      p.startHz = at(between(r, 0.45, 0.7)); p.endHz = p.startHz * between(r, 1, 1.06);
      p.jumpSemi = pick(r, [4, 5, 7, 12]); p.jumpAt = between(r, 0.12, 0.4);
      p.lengthMs = between(r, 120, 320); p.resMs = 10;
    } },
    jump: { label: 'Jump', make: function (r, at, p) {
      p.startHz = at(between(r, 0.15, 0.45)); p.endHz = at(between(r, 0.6, 0.95));
      p.bend = between(r, 0.2, 0.9); p.lengthMs = between(r, 70, 220); p.resMs = 4;
    } },
    shoot: { label: 'Shoot', make: function (r, at, p) {
      p.startHz = at(between(r, 0.7, 1)); p.endHz = at(between(r, 0.05, 0.4));
      p.bend = between(r, 0.2, 1); p.lengthMs = between(r, 90, 300); p.resMs = 4;
      if (r() < 0.3) { p.vibDepth = between(r, 0.5, 2); p.vibRate = between(r, 15, 35); }
    } },
    hit: { label: 'Hit', make: function (r, at, p) {
      p.startHz = at(between(r, 0.3, 0.6)); p.endHz = at(between(r, 0.0, 0.25));
      p.bend = between(r, 0, 0.8); p.lengthMs = between(r, 60, 180); p.resMs = 4;
      p.jitter = between(r, 1, 5); p.jitterMs = Math.round(between(r, 3, 8));
    } },
    explosion: { label: 'Explosion', make: function (r, at, p) {
      p.startHz = at(between(r, 0.2, 0.42)); p.endHz = at(between(r, 0.04, 0.14));
      p.bend = between(r, -0.2, 0.6); p.lengthMs = between(r, 300, 900); p.resMs = 4;
      p.jitter = between(r, 3, 7); p.jitterMs = Math.round(between(r, 4, 12));
      if (r() < 0.3) { p.chopMs = Math.round(between(r, 30, 80)); p.chopOn = between(r, 0.6, 0.85); }
    } },
    powerup: { label: 'Power-up', make: function (r, at, p) {
      p.startHz = at(between(r, 0.1, 0.35)); p.endHz = at(between(r, 0.6, 0.9));
      p.bend = between(r, -0.3, 0.3); p.lengthMs = between(r, 400, 900); p.resMs = 6;
      if (r() < 0.6) { p.arp1 = pick(r, [3, 4, 5]); p.arp2 = pick(r, [7, 7, 12]); p.arpMs = Math.round(between(r, 25, 60)); }
      else { p.vibDepth = between(r, 0.4, 1.2); p.vibRate = between(r, 10, 20); }
    } },
    select: { label: 'Select', make: function (r, at, p) {
      p.startHz = at(between(r, 0.45, 0.75)); p.endHz = p.startHz;
      p.lengthMs = between(r, 60, 220); p.resMs = 10;
      p.jumpSemi = pick(r, [5, 7, 12, 12]); p.jumpAt = between(r, 0.25, 0.5);
    } },
    blip: { label: 'Blip', make: function (r, at, p) {
      p.startHz = at(between(r, 0.4, 0.8)); p.endHz = p.startHz * between(r, 0.97, 1.03);
      p.lengthMs = between(r, 25, 80); p.resMs = 8;
    } },
    death: { label: 'Death', make: function (r, at, p) {
      p.startHz = at(between(r, 0.45, 0.75)); p.endHz = at(between(r, 0.0, 0.15));
      p.bend = between(r, -0.6, 0.2); p.lengthMs = between(r, 450, 1100); p.resMs = 8;
      p.vibDepth = between(r, 0.8, 3); p.vibRate = between(r, 5, 12);
    } },
    bounce: { label: 'Bounce', make: function (r, at, p) {
      p.startHz = at(between(r, 0.1, 0.35)); p.endHz = at(between(r, 0.45, 0.7));
      p.bend = between(r, 0.3, 0.9); p.lengthMs = between(r, 50, 110); p.resMs = 4;
      if (r() < 0.4) { p.repeats = 2; p.repeatGap = Math.round(between(r, 20, 60)); p.repeatShift = -pick(r, [2, 3, 5]); }
    } },
    alarm: { label: 'Alarm', make: function (r, at, p) {
      p.startHz = at(between(r, 0.4, 0.7)); p.endHz = p.startHz;
      p.arp1 = pick(r, [5, 7, 12, -5]); p.arpMs = Math.round(between(r, 70, 160));
      p.lengthMs = between(r, 600, 1200); p.resMs = 10;
    } },
    step: { label: 'Step', make: function (r, at, p) {
      p.startHz = at(between(r, 0.1, 0.32)); p.endHz = p.startHz * between(r, 0.75, 1);
      p.lengthMs = between(r, 6, 20); p.resMs = 2;
      p.jitter = between(r, 1, 3); p.jitterMs = 2;
    } }
  };

  /* A new sound of `type`, inside [loHz, hiHz]. */
  function generate(type, seed, loHz, hiHz) {
    var T = TYPES[type] || TYPES.blip;
    var r = rng(seed);
    var lo = hzToMidi(loHz || 200), hi = hzToMidi(hiHz || 4000);
    function at(x) { return midiToHz(lo + (hi - lo) * clamp(x, 0, 1)); }
    var p = defaults();
    T.make(r, at, p);
    p.type = type;
    p.seed = (Math.floor(r() * 0xFFFFFFFF) >>> 0) || 1;
    // a whole number of steps, so the sound does not end on a 1 ms sliver
    p.lengthMs = Math.max(p.resMs, Math.round(p.lengthMs / p.resMs) * p.resMs);
    return normalize(p);
  }

  /* A near neighbour of `p`: a few parameters nudged, never the structure
   * (arp intervals, repeats, chop on/off stay as they are). */
  function mutate(pIn, seed, amount) {
    var p = normalize(pIn);
    var r = rng(seed);
    var a = amount == null ? 1 : amount;
    PARAMS.forEach(function (d) {
      if (!d.mut || r() < 0.45) return;
      if (p.base === 'steps' && d.g === 'shape') return;
      if (d.k === 'chopOn' && !p.chopMs) return;
      if (d.k === 'vibRate' && !p.vibDepth) return;
      if (d.k === 'jitterMs' && !p.jitter) return;
      if (d.k === 'arpMs' && !p.arp1 && !p.arp2) return;
      if ((d.k === 'jumpAt') && !p.jumpSemi) return;
      if ((d.k === 'vibDepth' || d.k === 'jitter') && !p[d.k]) return;
      var v = p[d.k];
      if (d.log) v = v * Math.pow(2, (r() * 2 - 1) * d.mut * a);
      else v = v + (r() * 2 - 1) * d.mut * a * (d.max - d.min);
      if (d.step) v = Math.round(v / d.step) * d.step;
      p[d.k] = clamp(v, d.min, d.max);
    });
    if (p.jitter && r() < 0.5) p.seed = (Math.floor(r() * 0xFFFFFFFF) >>> 0) || 1;
    p.lengthMs = Math.round(p.lengthMs);
    return normalize(p);
  }

  /* Move and squeeze the sound into [loHz, hiHz]: squeeze only if it is
   * wider than that, then shift until it is inside. Returns new params. */
  function fitRange(pIn, loHz, hiHz) {
    var p = normalize(pIn);
    var lo = hzToMidi(loHz), hi = hzToMidi(hiHz);
    for (var pass = 0; pass < 3; pass++) {
      var s = stats(render(p));
      if (!s.hi) return p;
      var a = hzToMidi(s.lo), b = hzToMidi(s.hi);
      if (b - a > hi - lo && b > a) p.range = clamp(p.range * (hi - lo) / (b - a) * 0.98, 0, 3);
      s = stats(render(p));
      a = hzToMidi(s.lo); b = hzToMidi(s.hi);
      if (a < lo) p.shiftSemi += lo - a;
      else if (b > hi) p.shiftSemi -= b - hi;
      p.shiftSemi = Math.round(clamp(p.shiftSemi, -36, 36) * 10) / 10;
    }
    return normalize(p);
  }

  var api = {
    PARAMS: PARAMS, BY_KEY: BY_KEY, SCALES: SCALES, TYPES: TYPES, QUIET_HZ: QUIET_HZ,
    defaults: defaults, normalize: normalize, render: render, stats: stats,
    fromSteps: fromSteps, generate: generate, mutate: mutate, fitRange: fitRange,
    hzToMidi: hzToMidi, midiToHz: midiToHz
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.SfxSynth = api;
}(typeof window !== 'undefined' ? window : this));

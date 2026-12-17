/* Composer — the song: notes in, { f, ms } steps out.
 *
 * TIME is in ticks, 48 to a quarter note, so every length the page offers
 * is a whole number: a 1/32 is 6, a 1/16 triplet 8, a dotted 1/8 36. Ticks
 * become ms only when rendering, so changing the tempo moves nothing.
 *
 * ONE VOICE. The buzzer sounds one note at a time; the editor lets notes
 * overlap anyway, and renders them the way chiptunes always have:
 *   - overlapping notes (a chord) are ARPEGGIATED, cycling lowest to
 *     highest every `arpMs`, on one clock for the whole song;
 *   - a DRUM hit takes the buzzer for its few ms, then the melody comes
 *     back where it would have been by then -- like the mixer's music.
 *
 * GAP. A note that runs straight into the next is cut `gapMs` early, so
 * two notes read as two. Two touching notes of the SAME pitch always get
 * at least 8 ms, or the buzzer would play them as one long note.
 *
 * LENGTH. A looping song keeps its closing silence, so the loop lands on
 * the beat (as example_title_music does with its 2250 ms rest). A song
 * that plays once drops it.
 *
 * Plain script; loads in Node for the tests.
 */
(function (global) {
  'use strict';

  var Fmt = (typeof module !== 'undefined' && module.exports)
    ? require('../../shared/sfx-format.js') : global.SfxFormat;

  var PPQ = 48;
  var MIDI_LO = 48, MIDI_HI = 108;     // C3 .. C8, what the roll shows
  var QUIET_MIDI = 55;                 // G3, 196 Hz: below it, barely heard
  var SAME_PITCH_GAP = 8;

  var DRUMS = {
    hat:   { label: 'Hat',   steps: [[4400, 2], [3600, 2], [4800, 2], [3900, 2]] },
    snare: { label: 'Snare', steps: [[1900, 3], [1100, 3], [2500, 3], [1400, 3], [2100, 3],
                                     [950, 3], [1700, 3], [1250, 3], [2300, 3], [1000, 3]] },
    kick:  { label: 'Kick',  steps: [[520, 3], [400, 3], [300, 4], [220, 5], [160, 6]] }
  };
  var DRUM_ORDER = ['hat', 'snare', 'kick'];

  function hzToMidi(f) { return 69 + 12 * Math.log2(f / 440); }
  function midiToHz(m) { return 440 * Math.pow(2, (m - 69) / 12); }
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  function blank() {
    return { v: 1, name: 'theme', bpm: 120, beats: 4, bars: 4, loop: true,
             gapMs: 12, arpMs: 30, duty: 50, notes: [], drums: [] };
  }

  function normalize(s) {
    var d = blank(), out = {};
    for (var k in d) out[k] = (s && s[k] !== undefined) ? s[k] : d[k];
    out.name = Fmt.sanitizeName(out.name);
    out.bpm = clamp(Math.round(+out.bpm) || 120, 30, 300);
    out.beats = clamp(Math.round(+out.beats) || 4, 1, 12);
    out.bars = clamp(Math.round(+out.bars) || 4, 1, 256);
    out.loop = !!out.loop;
    out.gapMs = clamp(Math.round(+out.gapMs) || 0, 0, 200);
    out.arpMs = clamp(Math.round(+out.arpMs) || 30, 8, 200);
    out.duty = clamp(Math.round(+out.duty) || 50, 5, 50);
    out.notes = (Array.isArray(out.notes) ? out.notes : []).filter(function (n) {
      return n && isFinite(n.t) && isFinite(n.len) && isFinite(n.m) && n.len > 0;
    }).map(function (n) {
      return { t: Math.max(0, Math.round(n.t)), len: Math.max(1, Math.round(n.len)),
               m: clamp(Math.round(n.m), 24, 120) };
    });
    out.drums = (Array.isArray(out.drums) ? out.drums : []).filter(function (h) {
      return h && isFinite(h.t) && DRUMS.hasOwnProperty(h.k);
    }).map(function (h) { return { t: Math.max(0, Math.round(h.t)), k: h.k }; });
    return out;
  }

  function barTicks(s) { return s.beats * PPQ; }
  function songTicks(s) { return s.bars * barTicks(s); }
  function msPerTick(s) { return 60000 / (s.bpm * PPQ); }
  /* Every tick -> ms conversion goes through here, so boundaries agree. */
  function tickMs(s, t) { return Math.round(t * msPerTick(s)); }
  function songMs(s) { return tickMs(s, songTicks(s)); }

  /* The pitch sounding at every ms of the song (0 = silent), as an array. */
  function timeline(s) {
    var total = songMs(s);
    var arr = new Uint16Array(total);
    var notes = s.notes.slice().sort(function (a, b) { return a.t - b.t || a.m - b.m; });

    // where notes start, and at which pitches: for the gaps
    var startsAt = {};
    notes.forEach(function (n) {
      var ms = tickMs(s, n.t);
      (startsAt[ms] = startsAt[ms] || []).push(n.m);
    });

    // each note as a sounding interval [a, b) in ms
    var iv = [];
    notes.forEach(function (n) {
      var a = tickMs(s, n.t), e = tickMs(s, n.t + n.len);
      if (a >= total) return;
      var next = startsAt[e];
      var gap = 0;
      if (next) gap = next.indexOf(n.m) >= 0 ? Math.max(s.gapMs, SAME_PITCH_GAP) : s.gapMs;
      var b = e - gap;
      if (b - a < Math.max(4, (e - a) / 3)) b = a + Math.max(1, Math.ceil((e - a) / 2));
      b = Math.min(b, total);
      if (b > a) iv.push({ a: a, b: b, m: n.m, hz: Math.round(midiToHz(n.m)) });
    });

    // sweep: one note -> its pitch; several -> an arpeggio over them
    var events = iv.slice().sort(function (x, y) { return x.a - y.a; });
    var active = [], ei = 0;
    for (var ms = 0; ms < total; ms++) {
      while (ei < events.length && events[ei].a <= ms) {
        active.push(events[ei]);
        ei++;
      }
      if (!active.length) continue;
      var keep = [];
      for (var i = 0; i < active.length; i++) if (active[i].b > ms) keep.push(active[i]);
      active = keep;
      if (!active.length) continue;
      if (active.length === 1) { arr[ms] = active[0].hz; continue; }
      var byPitch = active.slice().sort(function (x, y) { return x.m - y.m; });
      // equal pitches count once
      var uniq = byPitch.filter(function (x, j) { return j === 0 || x.m !== byPitch[j - 1].m; });
      arr[ms] = uniq[Math.floor(ms / s.arpMs) % uniq.length].hz;
    }

    // drums take the buzzer for their few ms
    s.drums.forEach(function (h) {
      var t = tickMs(s, h.t);
      DRUMS[h.k].steps.forEach(function (st) {
        for (var j = 0; j < st[1] && t < total; j++, t++) arr[t] = st[0];
      });
    });
    return arr;
  }

  function render(sIn) {
    var s = normalize(sIn);
    var arr = timeline(s);
    var steps = [];
    for (var i = 0; i < arr.length; i++) {
      var last = steps[steps.length - 1];
      if (last && last.f === arr[i]) last.ms++;
      else steps.push({ f: arr[i], ms: 1 });
    }
    if (!s.loop) while (steps.length && steps[steps.length - 1].f === 0) steps.pop();
    return Fmt.mergeSteps(steps);
  }

  /* What the page warns about. */
  function check(sIn) {
    var s = normalize(sIn);
    var end = songTicks(s);
    var quiet = 0, beyond = 0, chords = 0;
    s.notes.forEach(function (n) {
      if (n.m < QUIET_MIDI) quiet++;
      if (n.t >= end) beyond++;
    });
    // a chord: a note starting while another (of another pitch) still sounds
    var sorted = s.notes.slice().sort(function (a, b) { return a.t - b.t; });
    for (var i = 0; i < sorted.length; i++) {
      for (var j = i + 1; j < sorted.length && sorted[j].t < sorted[i].t + sorted[i].len; j++) {
        if (sorted[j].m !== sorted[i].m) { chords++; break; }
      }
    }
    return { quiet: quiet, beyond: beyond, chords: chords };
  }

  /* An exported sound (no Composer settings in it) as notes at the song's
   * tempo: each sounding step one note, its timing rounded to the tick. */
  function fromSteps(steps, name, bpm) {
    var s = blank();
    s.name = name || 'imported';
    s.bpm = bpm || 120;
    s.gapMs = 0;
    var k = msPerTick(s), t = 0;
    steps.forEach(function (st) {
      if (st.f > 0) {
        var a = Math.round(t / k), b = Math.round((t + st.ms) / k);
        s.notes.push({ t: a, len: Math.max(1, b - a), m: Math.round(hzToMidi(st.f)) });
      }
      t += st.ms;
    });
    s.bars = Math.max(1, Math.ceil(Math.round(t / k) / barTicks(s)));
    // ending on a rest means the length matters: music that loops on the beat
    s.loop = steps.length > 0 && steps[steps.length - 1].f === 0;
    return normalize(s);
  }

  var api = {
    PPQ: PPQ, MIDI_LO: MIDI_LO, MIDI_HI: MIDI_HI, QUIET_MIDI: QUIET_MIDI,
    DRUMS: DRUMS, DRUM_ORDER: DRUM_ORDER,
    blank: blank, normalize: normalize, render: render, timeline: timeline, check: check,
    fromSteps: fromSteps, barTicks: barTicks, songTicks: songTicks, msPerTick: msPerTick,
    tickMs: tickMs, songMs: songMs, hzToMidi: hzToMidi, midiToHz: midiToHz
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.Song = api;
}(typeof window !== 'undefined' ? window : this));

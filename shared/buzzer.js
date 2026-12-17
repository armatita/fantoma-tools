/* Fantoma Tools — play a list of { f, ms } steps the way the arcade does.
 *
 * WHAT THE BOARD DOES (fantoma/docs/sound-format.md, engine/mixer.h): LEDC
 * toggles a pin, so the buzzer gets a PULSE wave -- 50% duty is a plain
 * square, less is softer and thinner (audio_play_duty). One note at a time,
 * frequency changed by the millisecond. That is what this plays: a pulse
 * wave of the asked duty, its pitch set at each step's start on the audio
 * clock, silent on freq 0.
 *
 * THE BUZZER FILTER (on by default). A small piezo is very quiet in the
 * bass and loudest around 2-4 kHz. Speakers are not, so a plain square
 * flatters low sounds that the arcade will barely play. The filter is a
 * rough imitation -- a high-pass and a resonant bump -- not a measurement;
 * trust the board over it.
 *
 *   Buzzer.play(steps, { duty: 50, piezo: true, loop: false,
 *                        onTick: function (ms) {}, onEnd: function () {} });
 *     -> { t0 }: the audio-clock time the first step starts, for
 *        anything that must line up with it (a metronome)
 *   Buzzer.stop();
 *   Buzzer.elapsed()            // ms since play() started, -1 if stopped
 *   Buzzer.note(hz, ms, duty)   // a single preview note
 *   var v = Buzzer.hold(hz, { duty, piezo });  v.set(hz);  v.release();
 *                               // a note held for as long as a key is
 *   Buzzer.click(when, accent)  // a metronome tick at audio time `when`;
 *                               // not a buzzer sound, so not filtered
 */
(function (global) {
  'use strict';

  var ctx = null;
  var waves = {};
  var current = null;          // { osc, out, raf, onEnd, t0 }
  var token = 0;
  var VOLUME = 0.22;

  function audio() {
    if (!ctx) ctx = new (global.AudioContext || global.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  /* A pulse wave of `duty` %, built from its Fourier series and NOT
   * normalised, so a thinner pulse is softer, as on the board. */
  function pulse(duty) {
    var d = Math.max(1, Math.min(50, Math.round(duty || 50)));
    if (waves[d]) return waves[d];
    var n = 96;
    var real = new Float32Array(n);
    var imag = new Float32Array(n);
    for (var k = 1; k < n; k++) real[k] = (2 / (k * Math.PI)) * Math.sin(k * Math.PI * d / 100);
    waves[d] = audio().createPeriodicWave(real, imag, { disableNormalization: true });
    return waves[d];
  }

  /* osc -> gate -> [buzzer filter] -> master. Returns { osc, gate, out }. */
  function chain(duty, piezo) {
    var c = audio();
    var osc = c.createOscillator();
    osc.setPeriodicWave(pulse(duty));
    var gate = c.createGain();
    gate.gain.value = 0;
    var out = c.createGain();
    out.gain.value = VOLUME;
    osc.connect(gate);
    if (piezo) {
      var hp = c.createBiquadFilter();
      hp.type = 'highpass'; hp.frequency.value = 420; hp.Q.value = 0.9;
      var bump = c.createBiquadFilter();
      bump.type = 'peaking'; bump.frequency.value = 3000; bump.Q.value = 0.9; bump.gain.value = 7;
      gate.connect(hp); hp.connect(bump); bump.connect(out);
      out.gain.value = VOLUME * 0.75;
    } else {
      gate.connect(out);
    }
    out.connect(c.destination);
    return { osc: osc, gate: gate, out: out };
  }

  function stop() {
    token++;
    if (!current) return;
    var cur = current;
    current = null;
    cancelAnimationFrame(cur.raf);
    try { cur.osc.stop(); } catch (e) { /* already stopped */ }
    setTimeout(function () { try { cur.out.disconnect(); } catch (e) { /* gone */ } }, 50);
    if (cur.onEnd) cur.onEnd(true);
  }

  function play(steps, opts) {
    opts = opts || {};
    stop();
    if (!steps || !steps.length) return;
    var my = ++token;
    var c = audio();
    var ch = chain(opts.duty || 50, opts.piezo !== false);
    var total = 0;
    steps.forEach(function (s) { total += s.ms; });
    if (!total) return;

    var t0 = c.currentTime + 0.03;
    // Schedule a few rounds ahead when looping; re-armed from onTick.
    var scheduledUntil = t0;
    function schedule(from) {
      var t = from;
      steps.forEach(function (s) {
        if (s.f > 0) {
          ch.osc.frequency.setValueAtTime(s.f, t);
          ch.gate.gain.setValueAtTime(1, t);
        } else {
          ch.gate.gain.setValueAtTime(0, t);
        }
        t += s.ms / 1000;
      });
      ch.gate.gain.setValueAtTime(0, t);
      return t;
    }
    scheduledUntil = schedule(t0);
    if (opts.loop) scheduledUntil = schedule(scheduledUntil);
    ch.osc.start(t0);
    if (!opts.loop) ch.osc.stop(scheduledUntil + 0.02);

    current = { osc: ch.osc, out: ch.out, raf: 0, onEnd: opts.onEnd, t0: t0 };
    function tick() {
      if (my !== token) return;
      var now = c.currentTime;
      var elapsed = (now - t0) * 1000;
      if (opts.loop) {
        if (scheduledUntil - now < total / 1000 + 0.1) scheduledUntil = schedule(scheduledUntil);
        if (opts.onTick && elapsed >= 0) opts.onTick(elapsed % total);
      } else {
        if (elapsed >= total) {
          var end = opts.onEnd;
          current.onEnd = null;
          current = null;
          setTimeout(function () { try { ch.out.disconnect(); } catch (e) { /* gone */ } }, 100);
          if (opts.onTick) opts.onTick(-1);
          if (end) end(false);
          return;
        }
        if (opts.onTick && elapsed >= 0) opts.onTick(elapsed);
      }
      current.raf = requestAnimationFrame(tick);
    }
    current.raf = requestAnimationFrame(tick);
    return { t0: t0 };
  }

  function elapsed() {
    return current ? (audio().currentTime - current.t0) * 1000 : -1;
  }

  function hold(hz, opts) {
    opts = opts || {};
    var c = audio();
    var ch = chain(opts.duty || 50, opts.piezo !== false);
    var t = c.currentTime + 0.005;
    ch.osc.frequency.setValueAtTime(hz, t);
    ch.gate.gain.setValueAtTime(1, t);
    ch.osc.start(t);
    var done = false;
    return {
      set: function (f) { if (!done) ch.osc.frequency.setValueAtTime(f, c.currentTime); },
      release: function () {
        if (done) return;
        done = true;
        var e = c.currentTime;
        ch.gate.gain.setValueAtTime(0, e);
        ch.osc.stop(e + 0.02);
        setTimeout(function () { try { ch.out.disconnect(); } catch (err) { /* gone */ } }, 100);
      }
    };
  }

  function click(when, accent) {
    var c = audio();
    var osc = c.createOscillator();
    var g = c.createGain();
    osc.type = 'sine';
    osc.frequency.value = accent ? 1760 : 1175;
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(accent ? 0.22 : 0.14, when + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0005, when + 0.04);
    osc.connect(g); g.connect(c.destination);
    osc.start(when); osc.stop(when + 0.05);
  }

  function note(hz, ms, duty, piezo) {
    var c = audio();
    var ch = chain(duty || 50, piezo !== false);
    var t = c.currentTime + 0.01;
    ch.osc.frequency.setValueAtTime(hz, t);
    ch.gate.gain.setValueAtTime(1, t);
    ch.gate.gain.setValueAtTime(0, t + ms / 1000);
    ch.osc.start(t);
    ch.osc.stop(t + ms / 1000 + 0.02);
    setTimeout(function () { try { ch.out.disconnect(); } catch (e) { /* gone */ } }, ms + 200);
  }

  global.Buzzer = {
    play: play,
    stop: stop,
    note: note,
    hold: hold,
    click: click,
    elapsed: elapsed,
    now: function () { return audio().currentTime; },
    isPlaying: function () { return !!current; }
  };
}(window));

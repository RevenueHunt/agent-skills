// Audio-led retiming of a take (edit.mjs): the voice sets the clock. Each beat (a voice-over line's marker up to the
// next line's marker) lasts its lines' spoken length plus the gap before the next line; the take's footage in that beat
// is retimed to fill it exactly, and one source-to-output time map drives the camera, the pointer, the overlays and the
// markers (so the subtitles too).
//
// The footage of a beat, by what it shows:
//   press    tutorial only: keep each click at 1×, including inside a cut;
//   cut      stretches no one sees (the take's cuts, cut and fade transitions): gone;
//   wait     a page loading at most LOAD_SHOWN s, a response wait about a second (replyShown), other waits 8x;
//   typing   4x (a clip's `typingSpeed` sets another); scrolling 3x; a pointer glide 1.5x;
//   hold     the shot list's holds: the beat's spare time, shared in proportion to their seconds (a hold longer than
//            its footage plays the footage, then freezes its last frame: the screen is still there, so nothing shows);
//            a beat without holds freezes its last frame;
//   read     the rest (clicks, results, replies, camera moves): 1x, down to 1/1.25 of its length only when a fixed
//            duration needs it.
// Every change of speed eases over RAMP s, so the picture never jumps but at a declared cut or fade.
// Without `duration` the clip lasts as long as its beats; with it, spare time goes to the beats' holds in proportion
// to their length, and a beat whose picture can't fit is flagged (never a faster whole clip).

export const GAP = 0.5; // build_demo.py's tight pacing: the silence before each anchored line
export const TAIL = 0.8; // after the last line: the builder wants 0.2 s, the clip closes wide on a still frame
export const HOLD_MIN = 0.15; // the shortest a hold plays
export const READ_MAX = 1.25; // the fastest a click, a result or a reply plays, when a fixed duration needs it
export const RAMP = 0.12; // seconds over which a change of speed eases
export const SPEED = { typing: 4, scrolling: 3, glide: 1.5, wait: 8 };
export const LOAD_SHOWN = 0.4;
export const replyShown = (length) => Math.min(length, 0.8 + 0.04 * length);
const SEAM = 0.2; // a cut shorter than this is the take reading boxes on a still screen: eased across, not a jump

// The take's footage as [a, b, kind, out] pieces in source order (out: output seconds for fixed kinds, null for holds
// and read). holds: [{a, b, weight}] from the shot list (edit-plan.mjs); cuts: every stretch cut.
export function classify(take, cuts, holds, typingSpeed = SPEED.typing, tutorial = false) {
  const spans = []; // [a, b, kind, priority, rate]
  if (tutorial) {
    for (const [i, [a, kind]] of take.presses.entries()) {
      if (kind !== 'down') continue;
      const b = take.presses[i + 1]?.[0] ?? a;
      const action = take.actions.find(({ start, end }) => a >= start && b <= end);
      // The press wins over cuts and wait speed, but never uses footage from a following hold or step.
      spans.push([Math.max(action?.start ?? 0, a - 0.06), Math.min(action?.end ?? b, b + 0.12), 'press', -1, 1]);
    }
  }
  for (const [a, b] of cuts) spans.push([a, b, 'cut', 0, Infinity]);
  for (const [i, hold] of holds.entries()) if (hold.b > hold.a) spans.push([hold.a, hold.b, `hold:${i}`, 1, null]);
  const answered = (take.replies ?? take.chat ?? []).map(([, at]) => at).sort((a, b) => a - b);
  for (const [a, b, kind] of take.waits ?? []) {
    if (kind === 'reply') {
      // The reply shows when it's answered: what follows the answer is the reply itself, read at 1x.
      const end = answered.find((at) => at > a && at < b) ?? b;
      spans.push([a, end, 'wait', 2, (end - a) / replyShown(end - a)]);
    } else spans.push([a, b, 'wait', 2, kind === 'load' ? (b - a) / Math.min(b - a, LOAD_SHOWN) : SPEED.wait]);
  }
  for (const action of take.actions) {
    const { step } = action;
    let typing = action.typing;
    // Takes filmed before these were logged: typing from the press into the field to the beat after it.
    if (!typing && step.type) typing = [(take.presses.filter(([t, k]) => k === 'up' && t >= action.start && t <= action.end).at(-1) ?? [action.start])[0], action.end - 0.45];
    if (typing) spans.push([...typing, 'typing', 3, typingSpeed]);
    const scrolling = action.scrolling ?? ((step.scroll || step.scrollInside) && [action.start, action.end]);
    if (scrolling) spans.push([...scrolling, 'scrolling', 3, SPEED.scrolling]);
    if (action.glide) spans.push([...action.glide, 'glide', 4, SPEED.glide]);
  }
  if (!take.actions.some((action) => action.glide)) {
    // Older takes: a glide is a run of pointer moves 12 ms apart.
    let run = null;
    for (const [i, [t]] of take.pointer.entries()) {
      if (run && t - take.pointer[i - 1][0] < 0.08) run[1] = t;
      else {
        if (run && run[1] - run[0] > 0.1) spans.push([run[0], run[1], 'glide', 4, SPEED.glide]);
        run = [t, t];
      }
    }
    if (run && run[1] - run[0] > 0.1) spans.push([run[0], run[1], 'glide', 4, SPEED.glide]);
  }
  // Holds are points too: a freeze goes exactly there.
  const edges = [...new Set([0, take.length, ...spans.flatMap(([a, b]) => [a, b]), ...holds.flatMap((hold) => [hold.a, hold.b])])].filter((t) => t >= 0 && t <= take.length).sort((x, y) => x - y);
  const pieces = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const [a, b] = [edges[i], edges[i + 1]];
    if (b - a < 1e-6) continue;
    const mid = (a + b) / 2;
    const span = spans.filter(([x, y]) => x <= mid && mid < y).sort((p, q) => p[3] - q[3])[0];
    const kind = span ? span[2] : 'read';
    const rate = span ? span[4] : 1;
    const prev = pieces.at(-1);
    if (prev && prev.kind === kind && prev.rate === rate && Math.abs(prev.b - a) < 1e-9) prev.b = b;
    else pieces.push({ a, b, kind, rate });
  }
  return pieces;
}

// Splits pieces at the beats' source starts; returns the beats with their pieces.
function intoBeats(pieces, starts, length) {
  const bounds = [0, ...starts, length];
  return bounds.slice(0, -1).map((from, i) => {
    const to = bounds[i + 1];
    const own = [];
    for (const p of pieces) {
      const a = Math.max(p.a, from);
      const b = Math.min(p.b, to);
      if (b - a > 1e-9) own.push({ ...p, a, b });
    }
    return { from, to, pieces: own };
  });
}

// Fits every beat to its target. spec: [{name, from (source seconds), target (output seconds)}], the intro first (from
// 0); duration: the fixed clip length or null. Returns the beats with each piece's and hold's output length, and flags.
export function fit(pieces, holds, spec, length, duration) {
  const beats = intoBeats(pieces, spec.slice(1).map((b) => b.from), length);
  for (const [i, beat] of beats.entries()) {
    beat.name = spec[i].name;
    beat.target = spec[i].target;
    beat.fixed = 0;
    beat.read = 0;
    for (const p of beat.pieces) {
      if (p.kind === 'read') beat.read += p.b - p.a;
      else if (!p.kind.startsWith('hold:')) beat.fixed += p.rate === Infinity ? 0 : (p.b - p.a) / p.rate;
    }
    // The beat's holds: those inside it and the freezes (holds without footage) at its points; a beat without any
    // freezes its last frame.
    beat.holds = holds.map((hold, h) => ({ ...hold, h })).filter((hold) => (hold.a >= beat.from && hold.a < beat.to) || (i === beats.length - 1 && hold.a >= beat.to));
    if (!beat.holds.some((hold) => hold.weight > 0)) beat.holds.push({ a: beat.to, b: beat.to, weight: 1, end: true });
    beat.min = beat.fixed + beat.read + beat.holds.length * HOLD_MIN;
    beat.squeezed = beat.fixed + beat.read / READ_MAX + beat.holds.length * HOLD_MIN;
    beat.length = Math.max(beat.target, beat.min);
  }
  const flags = [];
  if (duration) {
    let total = beats.reduce((sum, b) => sum + b.length, 0);
    if (total < duration) {
      // Spare time: to every beat but the intro, in proportion to its length.
      const spare = duration - total;
      const share = beats.slice(1).reduce((sum, b) => sum + b.length, 0);
      for (const beat of beats.slice(1)) beat.length += (spare * beat.length) / share;
    } else if (total > duration) {
      // Too long: clicks and results a little faster where the picture is longer than the voice.
      for (const beat of beats) {
        if (total <= duration) break;
        const cut = Math.min(total - duration, beat.length - Math.max(beat.target, beat.squeezed));
        if (cut > 0) [beat.length, total] = [beat.length - cut, total - cut];
      }
      if (total > duration + 1e-6) {
        const over = beats.filter((b) => b.length > b.target + 0.05);
        flags.push(`the clip needs ${total.toFixed(1)} s, its duration is ${duration} s` +
          (over.length ? `: ${over.map((b) => `beat "${b.name}" shows ${b.length.toFixed(1)} s of picture for ${b.target.toFixed(1)} s of voice`).join('; ')}` : ': the voice alone is longer: lengthen the clip or shorten lines'));
        for (const b of over) b.cantFit = true;
      }
    }
  }
  for (const beat of beats) {
    // Read at 1x unless the beat is shorter than its picture at 1x; the rest goes to the holds by weight.
    const forRead = Math.min(beat.read, beat.length - beat.fixed - beat.holds.length * HOLD_MIN);
    beat.readRate = beat.read > 0 ? Math.min(READ_MAX, beat.read / Math.max(forRead, 1e-9)) : 1;
    const spare = Math.max(0, beat.length - beat.fixed - beat.read / beat.readRate - beat.holds.length * HOLD_MIN);
    const weights = beat.holds.reduce((sum, hold) => sum + hold.weight, 0);
    for (const hold of beat.holds) hold.out = HOLD_MIN + (weights ? (spare * hold.weight) / weights : spare / beat.holds.length);
    for (const p of beat.pieces) {
      if (p.kind === 'read') p.out = (p.b - p.a) / beat.readRate;
      else if (p.kind.startsWith('hold:')) p.out = null; // set below, from the hold
      else p.out = p.rate === Infinity ? 0 : (p.b - p.a) / p.rate;
    }
  }
  return { beats, flags };
}

// The time map: output segments {o, len, s, v} (v source seconds per output second, 0 a freeze), with eased changes of
// speed, from the fitted beats.
export function timeMap(beats) {
  const segs = [];
  let o = 0;
  const push = (s, len, v, cut) => {
    if (len < 1e-6) return;
    const prev = segs.at(-1);
    if (prev && !cut && Math.abs(prev.v - v) < 1e-9 && Math.abs(prev.s + prev.v * prev.len - s) < 1e-6) prev.len += len;
    else segs.push({ o, len, s, v, cut: !!cut });
    o += len;
  };
  let lastEnd = 0; // source time the map has reached
  const freeze = (at, out) => {
    push(at, out, 0, Math.abs(at - lastEnd) > SEAM);
    lastEnd = at;
  };
  for (const beat of beats) {
    const freezes = beat.holds.filter((hold) => hold.b <= hold.a);
    for (const p of beat.pieces) {
      for (const hold of freezes) {
        if (hold.done || hold.a > p.a + 1e-9) continue;
        hold.done = true;
        freeze(hold.a, hold.out);
      }
      if (p.kind === 'cut') continue;
      const cut = p.a - lastEnd > SEAM;
      if (p.kind.startsWith('hold:')) {
        const hold = beat.holds.find((h) => `hold:${h.h}` === p.kind);
        const len = p.b - p.a;
        // Its footage at 1x, then its last frame, or the footage faster when the hold is shorter.
        const share = hold ? hold.out * (len / (hold.b - hold.a)) : HOLD_MIN;
        if (share >= len) {
          push(p.a, len, 1, cut);
          push(p.b, share - len, 0);
        } else push(p.a, share, len / share, cut);
      } else push(p.a, p.out, (p.b - p.a) / p.out, cut);
      lastEnd = p.b;
    }
    for (const hold of freezes) {
      if (hold.done) continue;
      hold.done = true;
      freeze(Math.min(hold.a, beat.to), hold.out);
    }
  }
  // Each change of speed between two joined segments eases linearly over RAMP s (less where a segment is short),
  // centred on the change, so each segment still covers its source exactly.
  for (const [i, seg] of segs.entries()) {
    const next = segs[i + 1];
    seg.hr = next && !next.cut ? Math.min(RAMP / 2, seg.len / 2, next.len / 2) : 0;
    if (next) next.hl = seg.hr;
    seg.hl ??= 0;
    seg.vp = segs[i - 1]?.v ?? seg.v;
    seg.vn = next?.v ?? seg.v;
  }
  const length = o;
  const toTake = (t) => {
    let lo = 0;
    let hi = segs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (segs[mid].o <= t) lo = mid;
      else hi = mid - 1;
    }
    const g = segs[lo];
    const u = Math.min(Math.max(0, t - g.o), g.len);
    let pos = g.s + g.v * u;
    if (g.hl) {
      const d = g.v - g.vp;
      pos += u < g.hl ? (d * g.hl) / 4 - (d * (g.hl * u - (u * u) / 2)) / (2 * g.hl) : 0;
    }
    if (g.hr && u > g.len - g.hr) {
      const w = u - (g.len - g.hr);
      pos += ((g.vn - g.v) * w * w) / (4 * g.hr);
    }
    return pos;
  };
  // Output time at which the take reaches source time s (the first, when a freeze holds it). With `after`, the end of
  // a freeze that holds it there: a zoom or a title right after a hold starts once the hold's rest is over.
  const toOutput = (s, after = false) => {
    let lo = 0;
    let hi = length;
    for (let i = 0; i < 50; i++) {
      const mid = (lo + hi) / 2;
      if (toTake(mid) < s - 1e-6) lo = mid;
      else hi = mid;
    }
    const held = after && segs.find((g) => g.v === 0 && Math.abs(g.s - s) < 1e-6 && g.o <= hi + 1e-6 && hi < g.o + g.len);
    return held ? held.o + held.len : hi;
  };
  // Output speed at t (source seconds per output second), for checks.
  const speedAt = (t, dt = 1 / 600) => (toTake(t + dt) - toTake(t - dt)) / (2 * dt);
  return { segs, length, toTake, toOutput, speedAt };
}

// One label per sustained faster stretch, not a different label on every frame of a ramp. The endpoints
// that meet a normal-speed stretch are where the existing ramp actually crosses 1×.
export function speedBadges(segs) {
  const badges = [];
  for (const { o, len, v, hl, hr, vp, vn, cut } of segs) {
    if (v <= 1 + 1e-9) continue;
    const a = hl && vp <= 1 ? o - hl + 2 * hl * (1 - vp) / (v - vp) : o;
    const b = hr && vn <= 1 ? o + len - hr + 2 * hr * (v - 1) / (v - vn) : o + len;
    const speed = v < 1.5 ? Math.max(1.1, Math.round(v * 10) / 10) : Math.round(v);
    const last = badges.at(-1);
    if (!cut && last?.speed === speed && Math.abs(last.b - a) < 1e-6) last.b = b;
    else badges.push({ a, b, speed });
  }
  return badges.filter(({ a, b }) => b - a > 0.4);
}

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classify, fit, HOLD_MIN, SPEED, timeMap } from '../scripts/retime.mjs';

// A small take: a load (cut), typing, a click with a reply, a hold, a second beat with a click and its result.
const take = {
  length: 12,
  cuts: [[0, 2], [5.0, 5.05]],
  waits: [[0, 2, 'load'], [6, 9, 'reply']],
  replies: [[5.9, 8.5]],
  pointer: [[0, 100, 100]],
  presses: [],
  actions: [
    { step: { goto: '/' }, start: 0, end: 2 },
    { step: { type: 'input', text: 'hi' }, start: 2, end: 5, glide: [2, 2.6], typing: [2.8, 4.5] },
    { step: { click: 'button', wait: 'reply' }, start: 5.05, end: 9.4, glide: [5.05, 5.5] },
    { step: { click: 'next' }, start: 10, end: 11.5, glide: [10, 10.4] },
  ],
};
const holds = [{ a: 9.4, b: 9.65, weight: 1 }];
const spec = (second) => [{ name: '(intro)', from: 0, target: 0.8 }, { name: 'one', from: 2, target: 6 }, { name: 'two', from: 10, target: second }];

test('pieces play at their speeds', () => {
  const pieces = classify(take, take.cuts, holds);
  const kind = (t) => pieces.find((p) => p.a <= t && t < p.b);
  assert.equal(kind(1).kind, 'cut');
  assert.equal(kind(3).rate, SPEED.typing);
  assert.equal(kind(2.3).rate, SPEED.glide);
  assert.equal(kind(7).kind, 'wait'); // thinking, until the reply is answered
  assert.equal(kind(8.8).kind, 'read'); // the reply itself
  assert.equal(kind(9.5).kind, 'hold:0');
});

test('beats last what the voice needs, the map follows them exactly and never jumps', () => {
  const pieces = classify(take, take.cuts, holds);
  const { beats, flags } = fit(pieces, holds, spec(3), take.length, null);
  assert.deepEqual(flags, []);
  assert.deepEqual(beats.map((b) => +b.length.toFixed(6)), [0.8, 6, 3]);
  const map = timeMap(beats);
  assert.ok(Math.abs(map.length - 9.8) < 1e-9);
  // The voice's markers land on the beats' starts, give or take an eased ramp.
  assert.ok(Math.abs(map.toTake(0.8) - 2) < 0.03);
  assert.ok(Math.abs(map.toTake(6.8) - 10) < 0.03);
  // Monotone, and the speed changes gradually but at the declared cut (the load) and the seam.
  let prev = -1;
  let prevV = map.speedAt(0.001);
  for (let t = 0.002; t < map.length; t += 1 / 600) {
    const p = map.toTake(t);
    assert.ok(p >= prev - 1e-9, `backwards at ${t}`);
    prev = p;
    const v = map.speedAt(t);
    const seam = map.segs.some((s, i) => i && Math.abs(s.o - t) < 0.004 && Math.abs(map.segs[i - 1].s + map.segs[i - 1].v * map.segs[i - 1].len - s.s) > 1e-6);
    if (!seam) assert.ok(Math.abs(v - prevV) < 0.2, `speed jumps at ${t.toFixed(3)}: ${prevV.toFixed(2)} -> ${v.toFixed(2)}`);
    prevV = v;
  }
  // The hold took the first beat's spare time, the second beat freezes its last frame.
  assert.ok(beats[1].holds[0].out > 1);
  assert.ok(beats[2].holds.some((h) => h.end));
});

test('a zoom right after a hold starts when the hold\'s rest ends, not when it begins', () => {
  const { beats } = fit(classify(take, take.cuts, holds), holds, spec(3), take.length, null);
  const map = timeMap(beats);
  const rest = map.segs.find((g) => g.v === 0 && Math.abs(g.s - 9.65) < 1e-6);
  assert.ok(rest.len > 1);
  assert.ok(map.toOutput(9.65) < rest.o + 0.1);
  assert.ok(Math.abs(map.toOutput(9.65, true) - (rest.o + rest.len)) < 1e-9);
  // Away from a freeze, both agree.
  assert.ok(Math.abs(map.toOutput(3.5, true) - map.toOutput(3.5)) < 1e-9);
});

test('a fixed duration fills spare time, or flags the beat whose picture cannot fit', () => {
  const pieces = classify(take, take.cuts, holds);
  const roomy = fit(pieces, holds, spec(3), take.length, 12);
  assert.deepEqual(roomy.flags, []);
  assert.ok(Math.abs(roomy.beats.reduce((s, b) => s + b.length, 0) - 12) < 1e-9);
  const tight = fit(pieces, holds, spec(0.5), take.length, 7.5);
  assert.equal(tight.flags.length, 1);
  assert.match(tight.flags[0], /beat "two"/);
  assert.ok(tight.beats[2].readRate <= 1.25 && tight.beats[2].length >= HOLD_MIN);
});

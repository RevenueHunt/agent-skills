import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cameraAt, MAX_ZOOM, outputMoves, VIEWPORT } from '../scripts/camera.mjs';
import { chapterFiles, plan } from '../scripts/edit-plan.mjs';
import { classify, speedBadges, timeMap } from '../scripts/retime.mjs';

const box = (x) => ({ x, y: 410, width: 120, height: 44 });
const url = 'https://example.test/';

test('tutorial eases between controls, repeating neither the same crop nor zooms during a manual override', () => {
  const actions = [
    { step: { goto: url }, start: 0, end: 1, boxes: {}, url },
    { step: { click: '#first' }, start: 2, end: 2.8, targetBox: box(550), boxes: {}, navigated: true, url: `${url}#next`, release: 2.5 },
    { step: { hover: '#same-place' }, start: 3, end: 3.8, targetBox: box(553), boxes: {} },
    { step: { type: '#next', text: 'Demo' }, start: 4, end: 4.8, targetBox: box(730), boxes: {} },
    { step: { click: '#ignored' }, start: 6, end: 6.8, targetBox: box(990), boxes: {} },
    { step: { click: '#resumed' }, start: 8, end: 8.8, targetBox: box(870), boxes: {} },
  ];
  const manual = { zoom: box(420), scale: 1.2, ms: 300 };
  const clear = { zoom: null, ms: 300 };
  const steps = [actions[0].step, { ...actions[1].step, transition: 'cut' }, actions[2].step, actions[3].step,
    manual, actions[4].step, clear, actions[5].step];
  const take = { actions, marks: [{ index: 4, t: 5 }, { index: 6, t: 7 }] };
  const clip = { mode: 'tutorial', steps, viewport: VIEWPORT };
  const edit = plan(clip, take);
  const clock = { toOutput: (t) => t, length: 10 };
  const moves = outputMoves(edit.moves, clock, VIEWPORT, true);
  const wide = { x: 0, y: 0, w: VIEWPORT.width };
  assert.deepEqual(moves.map(({ at }) => at), [0, 2, 4, 5, 7, 8, 9.3]);
  assert.deepEqual(cameraAt(moves, 0), wide);
  assert.deepEqual(cameraAt(moves, 9.99), wide);
  assert.equal(cameraAt(moves, 3).w, VIEWPORT.width / MAX_ZOOM);
  // A point midway through the pan is still just as zoomed, but between the two control centres.
  const pan = cameraAt(moves, 4.18);
  assert.equal(pan.w, moves[1].region.w);
  assert.ok(pan.x > moves[1].region.x && pan.x < moves[2].region.x);
  assert.equal(cameraAt(moves, 6.7).w, VIEWPORT.width / manual.scale);
  assert.deepEqual(cameraAt(moves, 7.5), wide);
  assert.equal(cameraAt(moves, 8.6).w, VIEWPORT.width / MAX_ZOOM);
  assert.equal(edit.transitions[0].kind, 'click');
  assert.deepEqual(edit.cuts, []);
  assert.equal(plan({ ...clip, mode: 'promo' }, take).transitions[0].kind, 'cut');
});

test('tutorial keeps the filmed press even inside a cut and leaves the following hold intact', () => {
  const take = {
    length: 3, actions: [{ start: 0.5, end: 1.2, step: { click: '#button' } }],
    pointer: [], presses: [[1, 'down'], [1.1, 'up']],
  };
  const holds = [{ a: 1.2, b: 1.45, weight: 1 }];
  const cuts = [[0.8, 1.2]];
  const pieces = classify(take, cuts, holds, 4, true);
  const at = (t) => pieces.find(({ a, b }) => a <= t && t < b);
  assert.equal(at(0.9).kind, 'cut');
  assert.equal(at(1.05).kind, 'press');
  assert.equal(at(1.05).rate, 1);
  assert.deepEqual(at(1.21), { a: 1.2, b: 1.45, kind: 'hold:0', rate: null });
});

test('speed badges follow sustained ramps but omit a short fast stretch', () => {
  let take = 0;
  const pieces = [[1, 1], [0.7, 2], [0.5, 1], [0.14, 8], [0.5, 1], [0.65, 3.8]].map(([out, v]) => {
    const a = take;
    take += out * v;
    return { a, b: take, out, kind: 'picture' };
  });
  const map = timeMap([{ pieces, holds: [] }]);
  const badges = speedBadges(map.segs);
  assert.deepEqual(badges.map(({ speed }) => speed), [2, 4]);
  assert.ok(Math.abs(badges[0].a - 0.94) < 1e-9);
  assert.ok(Math.abs(badges[0].b - 1.76) < 1e-9);
  assert.ok(Math.abs(badges[1].b - map.length) < 1e-9);
  assert.ok(map.speedAt(badges[0].a - 0.01) <= 1 + 1e-9);
  assert.ok(map.speedAt(badges[0].a + 0.01) > 1);
  assert.ok(map.speedAt(badges[0].b - 0.01) > 1);
  assert.ok(map.speedAt(badges[0].b + 0.01) <= 1 + 1e-9);
});

test('chapter marks are editable in promo and write both formats from the output clock', () => {
  const goto = { goto: url };
  const clip = { viewport: VIEWPORT, steps: [goto, { chapter: 'Start' }, { hold: 1 }, { chapter: 'Pick A & B' }, { marker: 'continue' }] };
  const take = { actions: [{ step: goto, start: 0, end: 1, boxes: {} }], marks: [{ index: 1, t: 1, to: 1.3 }, { index: 2, t: 1.3 }] };
  const edit = plan(clip, take);
  assert.equal(edit.markers.continue, 1.3);
  assert.deepEqual(edit.chapters, [{ at: 1, text: 'Start' }, { at: 1.3, text: 'Pick A & B' }]);
  const clock = { length: 3610.123, toOutput: (t, after) => { assert.ok(after); return t * 10 + 3592.678; } };
  const { vtt, text } = chapterFiles(edit.chapters, clock);
  assert.equal(text, '0:00 Start\n1:00:05 Pick A & B\n');
  assert.equal(vtt, 'WEBVTT\n\n00:00:00.000 --> 01:00:05.678\nStart\n\n01:00:05.678 --> 01:00:10.123\nPick A &amp; B\n');
});

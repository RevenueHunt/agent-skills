import { controlMove, filmedPart, isEditStep, lintSteps, regionFor, TRANSITIONS } from './camera.mjs';

export const canon = (value) => JSON.stringify(value, (key, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v));

// The shot list against the take: the actions must be the ones filmed; the edit steps get their times (take seconds)
// and boxes, the holds their footage, the changes of screen their transitions (camera.mjs), with what they cut.
export function plan(clip, take) {
  const { viewport } = clip;
  const tutorial = clip.mode === 'tutorial';
  lintSteps(clip.steps, clip.closeZoomed);
  const marks = take.marks && new Map(take.marks.map((mark) => [mark.index, mark]));
  const moves = []; // camera moves, take time
  const markers = Object.create(null);
  const overlays = [];
  const chapters = [];
  const transitions = []; // {at: take time the new screen is ready, kind, step}
  const cuts = [];
  const holds = []; // {a, b, weight}: a hold's footage (none: a freeze at a)
  let url = null; // the screen before
  let k = 0; // the next of the take's actions
  let at = 0;
  let boxes = {};
  let chapterAt = 0;
  // A take filmed before holds were the edit pass's logged them as actions: one where the shot list has a hold is
  // that hold's footage, any other is footage held as short as a hold can be.
  const oldHold = () => (take.actions[k]?.step.hold !== undefined ? take.actions[k++] : null);
  for (const [index, step] of clip.steps.entries()) {
    if (step.chapter !== undefined) {
      chapters.push({ at: chapterAt, text: step.chapter.trim() });
      continue;
    }
    if (!isEditStep(step)) {
      for (let h; (h = oldHold()); ) holds.push({ a: h.start, b: h.end, weight: 0 });
      const action = take.actions[k++];
      if (!action || canon(filmedPart(action.step)) !== canon(filmedPart(step))) throw new Error(`step ${index + 1} ${JSON.stringify(step)} is not the one filmed (${JSON.stringify(action?.step)}): film again`);
      if (step.goto) moves.push({ kind: 'wide', at: action.start, region: regionFor(null, undefined, [], viewport), ms: 0 });
      if (tutorial) {
        const move = controlMove(action, boxes, clip.pin ?? [], viewport);
        if (move) moves.push(move);
      }
      if (step.transition && !TRANSITIONS.includes(step.transition)) throw new Error(`step ${index + 1}: transition ${step.transition} is not one of ${TRANSITIONS.join(', ')}`);
      if (step.transition && !(action.navigated && url)) throw new Error(`step ${index + 1}: transition ${step.transition}, but the step doesn't change the screen`);
      if (action.navigated && url) {
        const kind = tutorial && step.click ? 'click' :
          step.transition ?? (new URL(url).host !== new URL(action.url).host ? 'fade' : step.click ? 'click' : 'cut');
        if (kind === 'click' && !step.click) throw new Error(`step ${index + 1}: a click transition needs a filmed click (this screen opens by its address): film a click, or mark it cut or fade`);
        // A click keeps its load, faster; a cut or a fade goes from the old screen straight to the new one ready.
        const load = (take.waits ?? []).filter(([a, b, k]) => k === 'load' && a >= action.start - 0.001 && b <= action.end + 0.001).at(-1);
        const ready = load?.[1] ?? action.end;
        if (kind !== 'click') cuts.push([step.click ? action.release + 0.1 : action.start, ready]);
        transitions.push({ at: ready, kind, step: index + 1 });
      }
      if (action.url) url = action.url;
      ({ end: at, boxes } = action);
      chapterAt = at;
      continue;
    }
    const mark = marks?.get(index - chapters.length);
    if (step.hold !== undefined) {
      if (!(step.hold >= 0)) throw new Error(`step ${index + 1}: hold ${step.hold} is not a number of seconds`);
      const h = marks ? null : oldHold();
      if (h) at = h.end;
      chapterAt = mark?.to ?? at;
      holds.push(mark ? { a: mark.t, b: mark.to, weight: step.hold } : h ? { a: h.start, b: h.end, weight: step.hold } : { a: at, b: at, weight: step.hold });
      continue;
    }
    const t = mark?.t ?? at;
    chapterAt = mark?.to ?? t;
    if (step.marker) markers[step.marker] = t;
    else if (step.title) overlays.push({ kind: 'title', text: step.title, at: t, for: step.for ?? 2.8, place: step.place });
    else if (step.card) overlays.push({ kind: 'card', text: step.card, sub: step.sub ?? '', width: step.width, at: t });
    else if (step.zoom !== undefined) {
      let box = step.zoom;
      if (typeof box === 'string') {
        box = boxes[`${step.top ? 'top:' : ''}${box}`];
        if (!box) throw new Error(`step ${index + 1}: the take has no box for ${step.zoom} there (add it to the clip's focus and film again)`);
        const [l, t, w, h] = step.area ?? [0, 0, 1, 1];
        box = { x: box.x + box.width * l, y: box.y + box.height * t, width: box.width * w, height: box.height * h };
      }
      const pins = (clip.pin ?? []).map((selector) => boxes[selector]).filter(Boolean);
      moves.push({ kind: 'manual', unlock: box === null, at: t, region: regionFor(box, step.scale, pins, viewport), ms: step.ms ?? 900 });
    }
  }
  for (let h; (h = oldHold()); ) holds.push({ a: h.start, b: h.end, weight: 0 });
  if (k !== take.actions.length) throw new Error(`the shot list has fewer action steps than the take: film again`);
  return { moves, markers, overlays, transitions, cuts, holds, chapters };
}

const shortTime = (seconds) => {
  const whole = Math.floor(seconds);
  const minutes = Math.floor(whole / 60);
  const ss = String(whole % 60).padStart(2, '0');
  return minutes < 60 ? `${minutes}:${ss}` : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${ss}`;
};
const vttTime = (ms) => {
  const parts = shortTime(ms / 1000).split(':');
  const [sec, min, hour = '0'] = parts.reverse();
  return `${[hour, min, sec].map((n) => n.padStart(2, '0')).join(':')}.${String(ms % 1000).padStart(3, '0')}`;
};

export function chapterFiles(marks, clock) {
  const duration = Math.round(clock.length * 1000);
  const starts = marks.map(({ at }, i) => i === 0 ? 0 : Math.round(clock.toOutput(at, true) * 1000));
  const chapters = marks.map(({ text }, i) => {
    const end = starts[i + 1] ?? duration;
    if (starts[i] >= end) throw new Error(`chapter "${text}" needs a distinct start before the next chapter or the end`);
    return { text, a: starts[i] / 1000, b: end / 1000, label: shortTime(starts[i] / 1000) };
  });
  const escape = (text) => text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  return {
    chapters,
    vtt: `WEBVTT\n\n${chapters.map(({ text }, i) => `${vttTime(starts[i])} --> ${vttTime(starts[i + 1] ?? duration)}\n${escape(text)}\n`).join('\n')}`,
    text: chapters.map(({ label, text }) => `${label} ${text}\n`).join(''),
  };
}

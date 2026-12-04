// Compose an eased camera crop of a wide take; pins stay in view and the camera never follows the pointer.
// See references/screen-demo.md for camera and transition rules.

export const VIEWPORT = { width: 1440, height: 900 };
export const MAX_ZOOM = 1.9;

// Steps that only the edit pass reads: they can change after the take without filming again. Every other step is an
// action the take performed, and must stay as it was filmed. A hold is the edit pass's: the take films a short one, the
// edit pass makes it as long as its beat needs.
export const EDIT_KINDS = ['zoom', 'title', 'card', 'marker', 'hold'];
export const isEditStep = (step) => EDIT_KINDS.some((kind) => step[kind] !== undefined);
// An action step as filmed: `transition` is the edit pass's, so changing it needs no new take.
export const filmedPart = ({ transition, ...step }) => step;
export const TRANSITIONS = ['click', 'cut', 'fade'];
export const FADE = 0.3; // seconds

// A zoom's place: its target and the part of it.
const spotOf = (step) => JSON.stringify([step.zoom, step.area ?? null, !!step.top]);

// The rules a shot list can break before any box is known.
export function lintSteps(steps, closeZoomed = false) {
  let at = null; // where the camera is
  let left = null; // the spot it last zoomed out of
  for (const [index, step] of steps.entries()) {
    if (step.run !== undefined && (!Array.isArray(step.run) || step.run.some((arg) => typeof arg !== 'string') || !step.run[0]?.trim())) {
      throw new Error(`step ${index + 1}: run needs [command, ...args] as strings`);
    }
    if (step.goto) [at, left] = [null, null]; // a new page is a new place, and opens wide
    if (step.zoom === undefined) continue;
    if (step.zoom === null) [left, at] = [at, null];
    else {
      if (spotOf(step) === left) throw new Error(`step ${index + 1}: zooms back in on ${spotOf(step)}, the spot it just left (one zoom per place)`);
      at = spotOf(step);
    }
    if (step.scale > MAX_ZOOM) throw new Error(`step ${index + 1}: scale ${step.scale} is past ${MAX_ZOOM}x (don't over-zoom)`);
  }
  if (at && !closeZoomed) throw new Error('the clip ends zoomed in: end wide (zoom: null, then a hold)');
}

const wide = (viewport) => ({ x: 0, y: 0, w: viewport.width });

// The region (CSS px of the wide take, the height follows the viewport aspect ratio) that puts `box` in the middle: at `scale`,
// else as large as fits with a margin, at most 1.9x; inside the page, and holding every visible pinned box (zoomed
// less when the box and a pinned one don't both fit).
export function regionFor(box, scale, pins = [], viewport = VIEWPORT) {
  if (!box) return wide(viewport);
  const { width: W, height: H } = viewport;
  let s = Math.min(MAX_ZOOM, scale ?? Math.min(W * 0.94 / box.width, H * 0.8 / box.height));
  for (const pin of pins) {
    const width = Math.max(box.x + box.width, pin.x + pin.width) - Math.min(box.x, pin.x);
    const height = Math.max(box.y + box.height, pin.y + pin.height) - Math.min(box.y, pin.y);
    s = Math.min(s, W / width, H / height);
  }
  s = Math.max(1, s);
  const w = W / s;
  const h = H / s;
  let x = box.x + box.width / 2 - w / 2;
  let y = box.y + box.height / 2 - h / 2;
  for (const pin of pins) {
    // The least move that brings the pinned box in.
    x = Math.min(Math.max(x, pin.x + pin.width - w), pin.x);
    y = Math.min(Math.max(y, pin.y + pin.height - h), pin.y);
  }
  return { x: Math.min(Math.max(0, x), W - w), y: Math.min(Math.max(0, y), H - h), w };
}

// Slow in, slow out (cubic).
export const ease = (k) => (k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2);

// The camera at output time t from its moves [{at, region, ms}] (sorted): each move eases from where the camera was
// when it started, even halfway through the move before.
export function cameraAt(moves, t, viewport = VIEWPORT) {
  let region = wide(viewport);
  for (const [i, move] of moves.entries()) {
    if (move.at > t) break;
    const until = moves[i + 1]?.at <= t ? moves[i + 1].at : t;
    const e = ease(move.ms > 0 ? Math.min(1, (until - move.at) / (move.ms / 1000)) : 1);
    region = { x: region.x + (move.region.x - region.x) * e, y: region.y + (move.region.y - region.y) * e, w: region.w + (move.region.w - region.w) * e };
  }
  return region;
}

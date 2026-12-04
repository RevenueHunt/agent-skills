#!/usr/bin/env node
// Voice each line and fit the take's beats to it, then compose the camera, pointer, titles and transitions.
// The picture goes to build_demo.py at natural speed for the voice mix and subtitles.
// See references/screen-demo.md for CLI and the shot-list format.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { ffprobe, HERE, options, python, readClip } from './rig.mjs';
import { cameraAt, FADE, filmedPart, isEditStep, lintSteps, regionFor, TRANSITIONS, VIEWPORT } from './camera.mjs';
import { classify, fit, GAP, TAIL, timeMap } from './retime.mjs';

const FPS = 30;

function input() {
  try {
    const [file, ...args] = process.argv.slice(2);
    if (!file || file.startsWith('--')) throw new Error('usage: node edit.mjs <shot-list.json> --out <dir> [--storyboard | --timing]');
    return { clip: readClip(file), ...options(args, ['--storyboard', '--timing']) };
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exit(1);
  }
}
const { clip, out, mode } = input();
const { id, viewport } = clip;
const work = join(out, 'work', id);
// The take that latest points at, or an older take directly in work/<id>/.
const takeDir = existsSync(join(work, 'latest')) ? realpathSync(join(work, 'latest')) : work;
const framesFrom = relative(work, takeDir); // compose.html sits in work/<id>/
const canon = (value) => JSON.stringify(value, (key, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v));
const last = (list, t) => {
  // The last [t, ...] entry at or before t (the first one before any), by bisection.
  let lo = 0;
  let hi = list.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (list[mid][0] <= t) lo = mid;
    else hi = mid - 1;
  }
  return list[lo];
};

// The shot list against the take: the actions must be the ones filmed; the edit steps get their times (take seconds)
// and boxes, the holds their footage, the changes of screen their transitions (camera.mjs), with what they cut.
function plan(take) {
  lintSteps(clip.steps, clip.closeZoomed);
  const marks = take.marks && new Map(take.marks.map((mark) => [mark.index, mark]));
  const moves = []; // camera moves, take time
  const markers = Object.create(null);
  const overlays = [];
  const transitions = []; // {at: take time the new screen is ready, kind, step}
  const cuts = [];
  const holds = []; // {a, b, weight}: a hold's footage (none: a freeze at a)
  let url = null; // the screen before
  let k = 0; // the next of the take's actions
  let at = 0;
  let boxes = {};
  // A take filmed before holds were the edit pass's logged them as actions: one where the shot list has a hold is
  // that hold's footage, any other is footage held as short as a hold can be.
  const oldHold = () => (take.actions[k]?.step.hold !== undefined ? take.actions[k++] : null);
  for (const [index, step] of clip.steps.entries()) {
    if (!isEditStep(step)) {
      for (let h; (h = oldHold()); ) holds.push({ a: h.start, b: h.end, weight: 0 });
      const action = take.actions[k++];
      if (!action || canon(filmedPart(action.step)) !== canon(filmedPart(step))) throw new Error(`step ${index + 1} ${JSON.stringify(step)} is not the one filmed (${JSON.stringify(action?.step)}): film again`);
      if (step.goto) moves.push({ at: action.start, region: regionFor(null, undefined, [], viewport), ms: 0 }); // a new page opens wide
      if (step.transition && !TRANSITIONS.includes(step.transition)) throw new Error(`step ${index + 1}: transition ${step.transition} is not one of ${TRANSITIONS.join(', ')}`);
      if (step.transition && !(action.navigated && url)) throw new Error(`step ${index + 1}: transition ${step.transition}, but the step doesn't change the screen`);
      if (action.navigated && url) {
        const kind = step.transition ?? (new URL(url).host !== new URL(action.url).host ? 'fade' : step.click ? 'click' : 'cut');
        if (kind === 'click' && !step.click) throw new Error(`step ${index + 1}: a click transition needs a filmed click (this screen opens by its address): film a click, or mark it cut or fade`);
        // A click keeps its load, faster; a cut or a fade goes from the old screen straight to the new one ready.
        const load = (take.waits ?? []).filter(([a, b, k]) => k === 'load' && a >= action.start - 0.001 && b <= action.end + 0.001).at(-1);
        const ready = load?.[1] ?? action.end;
        if (kind !== 'click') cuts.push([step.click ? action.release + 0.1 : action.start, ready]);
        transitions.push({ at: ready, kind, step: index + 1 });
      }
      if (action.url) url = action.url;
      ({ end: at, boxes } = action);
      continue;
    }
    const mark = marks?.get(index);
    if (step.hold !== undefined) {
      if (!(step.hold >= 0)) throw new Error(`step ${index + 1}: hold ${step.hold} is not a number of seconds`);
      const h = marks ? null : oldHold();
      if (h) at = h.end;
      holds.push(mark ? { a: mark.t, b: mark.to, weight: step.hold } : h ? { a: h.start, b: h.end, weight: step.hold } : { a: at, b: at, weight: step.hold });
      continue;
    }
    const t = mark?.t ?? at;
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
      moves.push({ at: t, region: regionFor(box, step.scale, pins, viewport), ms: step.ms ?? 900 });
    }
  }
  for (let h; (h = oldHold()); ) holds.push({ a: h.start, b: h.end, weight: 0 });
  if (k !== take.actions.length) throw new Error(`the shot list has fewer action steps than the take: film again`);
  return { moves, markers, overlays, transitions, cuts, holds };
}

// The beats: the intro up to the first line's marker, then one per anchored line (with the unanchored lines after it),
// each as long as its lines plus the gap before the next line (the last: plus the tail).
function beatsOf(markers, lengths) {
  const initial = clip.initialSilence ?? 0.8;
  const spec = [{ name: '(intro)', from: 0, target: initial, lines: [] }];
  for (const [i, line] of clip.narration.entries()) {
    // A pause after a line: silence before the next line, which the builder only keeps for a line at its own marker.
    const pause = line.pauseAfter ?? 0;
    if (pause && clip.narration[i + 1] && !clip.narration[i + 1].anchor) throw new Error(`line ${i + 1}: pauseAfter needs the next line anchored to a marker`);
    if (line.anchor === undefined || line.anchor === null) {
      const beat = spec.at(-1);
      beat.target += lengths[i] + pause;
      beat.lines.push(i);
      continue;
    }
    if (typeof line.anchor !== 'string') throw new Error(`line ${i + 1}: anchor ${line.anchor}: the voice sets the clock, so anchor lines to markers`);
    if (!(line.anchor in markers)) throw new Error(`line ${i + 1}: no marker "${line.anchor}" in the shot list`);
    if (spec.some((beat) => beat.name === line.anchor)) throw new Error(`line ${i + 1}: marker "${line.anchor}" starts two lines`);
    if (markers[line.anchor] < spec.at(-1).from) throw new Error(`line ${i + 1}: marker "${line.anchor}" comes before the line before it`);
    if (spec.length > 1 || spec[0].lines.length) spec.at(-1).target += GAP;
    spec.push({ name: line.anchor, from: markers[line.anchor], target: lengths[i] + pause, lines: [i] });
  }
  spec.at(-1).target += TAIL;
  return spec;
}

// The clock: the beats fitted (retime.mjs) and the one time map from them, with every marker in output seconds.
function clockOf(take, edit, lengths) {
  const spec = beatsOf(edit.markers, lengths);
  const pieces = classify(take, [...take.cuts, ...edit.cuts], edit.holds, clip.typingSpeed);
  const { beats, flags } = fit(pieces, edit.holds, spec, take.length, clip.duration ?? null);
  const map = timeMap(beats);
  // A clip of whole frames: its own duration, or its beats' rounded up to a tenth (the rest a still last frame).
  const length = clip.duration ?? Math.ceil(map.length * 10 - 1e-6) / 10;
  const starts = Object.create(null);
  beats.reduce((o, beat) => ((starts[beat.name] = o), o + beat.length), 0);
  const markers = Object.fromEntries(Object.entries(edit.markers).map(([name, t]) => [name, +(starts[name] ?? map.toOutput(t)).toFixed(3)]));
  return { ...map, length, picture: map.length, beats, flags, markers };
}

// The page that draws each output frame: the take's frame cropped by the camera (Chrome scales it, sub-pixel, so a
// slow pan doesn't step), the pointer, a title, the end card. Calm: a dark pill at the top, out of the subtitles' way.
const COMPOSE = `<!doctype html><meta charset="utf-8"><style>
  body { margin: 0; width: ${viewport.width}px; height: ${viewport.height}px; overflow: hidden; background: #fff;
    font-family: Inter, -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Segoe UI', sans-serif; }
  #cam { position: absolute; inset: 0; transform-origin: 0 0; }
  #cam img { display: block; width: ${viewport.width}px; height: ${viewport.height}px; }
  #fade { position: absolute; inset: 0; width: 100%; height: 100%; }
  #pointer { position: absolute; left: 0; top: 0; width: 22px; height: 22px; transform-origin: 4px 2px;
    filter: drop-shadow(0 1px 2px rgb(0 0 0 / 35%)); }
  #title { position: absolute; top: 14px; padding: 12px 26px; border-radius: 999px; background: rgb(26 26 26 / 92%);
    color: #fff; font-size: 28px; font-weight: 600; letter-spacing: -0.01em; line-height: 1.25; white-space: nowrap;
    box-shadow: 0 8px 28px rgb(0 0 0 / 22%); }
  #card { position: absolute; inset: 0; display: grid; place-content: center; gap: 18px; text-align: center;
    background: #f1f1f1; color: #303030; }
  #card.side { padding: 0 48px; }
  #card.side b { width: 620px; justify-self: center; text-wrap: balance; }
  #card b { font-size: 56px; font-weight: 700; letter-spacing: -0.02em; }
  #card span { font-size: 30px; font-weight: 450; color: #616161; }
</style>
<div id="cam"><img></div><img id="fade">
<svg id="pointer" viewBox="0 0 22 22"><path d="M4 2.5v15.2l4-3.9 2.6 6 2.6-1.1-2.6-5.9h5.6z" fill="#111" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></svg>
<div id="title"></div><div id="card"><b></b><span></span></div>
<script>
  const $ = (s) => document.querySelector(s);
  window.draw = async ({ frame, region, pointer, pressed, title, card, fade }) => {
    const img = $('#cam img');
    if (img.getAttribute('src') !== frame) { img.src = frame; await img.decode(); }
    $('#fade').style.display = fade ? '' : 'none';
    if (fade) {
      if ($('#fade').getAttribute('src') !== fade.src) { $('#fade').src = fade.src; await $('#fade').decode(); }
      $('#fade').style.opacity = fade.opacity;
    }
    const s = ${viewport.width} / region.w;
    $('#cam').style.transform = 'scale(' + s + ') translate(' + -region.x + 'px, ' + -region.y + 'px)';
    $('#pointer').style.display = pointer ? '' : 'none';
    if (pointer) $('#pointer').style.transform = 'translate(' + (pointer.x - 4) + 'px, ' + (pointer.y - 2) + 'px) scale(' + (pressed ? 0.85 : 1) + ')';
    $('#title').style.display = title ? '' : 'none';
    if (title) {
      $('#title').textContent = title.text;
      $('#title').style.opacity = title.opacity;
      $('#title').style.left = title.place === 'left' ? '40px' : '50%';
      $('#title').style.translate = title.place === 'left' ? '0' : '-50% 0';
    }
    $('#card').style.display = card ? '' : 'none';
    if (card) {
      $('#card b').textContent = card.text; $('#card span').textContent = card.sub; $('#card').style.opacity = card.opacity;
      $('#card').classList.toggle('side', card.right !== null);
      $('#card').style.right = card.right === null ? '0' : ${viewport.width} - card.right + 'px';
    }
  };
</script>`;

// What every output frame shows (time in output seconds), and a page that draws it.
async function composer(take, { moves, overlays, transitions }, clock) {
  const outMoves = moves.map((move) => ({ ...move, at: clock.toOutput(move.at, true) })).sort((a, b) => a.at - b.at);
  const placed = overlays.map((overlay) => {
    const a = clock.toOutput(overlay.at, true);
    return { ...overlay, a, b: overlay.kind === 'card' ? Infinity : Math.min(clock.length, a + overlay.for) };
  });
  const fades = transitions.filter((tr) => tr.kind === 'fade').map((tr) => clock.toOutput(tr.at));
  const fade = (t, a, b) => Math.max(0, Math.min(1, (t - a) / 0.35, (b - t) / 0.35));
  const stateAt = (t) => {
    const ts = clock.toTake(t);
    const region = cameraAt(outMoves, t, viewport);
    const s = viewport.width / region.w;
    const [, px, py] = last(take.pointer, ts);
    const press = take.presses.length ? last(take.presses, ts) : null;
    const pressed = press && press[0] <= ts && (press[1] === 'down' || ts - press[0] < 0.12);
    const title = placed.find((o) => o.kind === 'title' && t >= o.a && t <= o.b);
    const card = placed.find((o) => o.kind === 'card' && t >= o.a);
    const fading = fades.findIndex((at) => t >= at && t < at + FADE);
    return {
      frame: join(framesFrom, last(take.frames, ts)[1]),
      region: { x: +region.x.toFixed(2), y: +region.y.toFixed(2), w: +region.w.toFixed(2) },
      pointer: card ? null : { x: +((px - region.x) * s).toFixed(1), y: +((py - region.y) * s).toFixed(1) },
      pressed,
      title: title && { text: title.text, place: title.place, opacity: +fade(t, title.a, title.b).toFixed(3) },
      // A card with a width covers the page left of that x (CSS px of the wide take), wherever the camera is.
      card: card && { text: card.text, sub: card.sub, right: card.width ? +((card.width - region.x) * s).toFixed(1) : null, opacity: +fade(t, card.a, Infinity).toFixed(3) },
      // A cross-fade shows the old screen's last frame over the new one, fading out.
      fade: fading < 0 ? null : { src: `fade-${fading}.jpg`, opacity: +(1 - (t - fades[fading]) / FADE).toFixed(3) },
    };
  };
  writeFileSync(join(work, 'compose.html'), COMPOSE);
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  await page.goto(pathToFileURL(join(work, 'compose.html')).href);
  const cdp = await page.context().newCDPSession(page);
  const draw = async (state) => {
    await page.evaluate((st) => window.draw(st), state);
    return Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 94 })).data, 'base64');
  };
  // The old screen of each fade, drawn once.
  for (const [i, at] of fades.entries()) writeFileSync(join(work, `fade-${i}.jpg`), await draw(stateAt(Math.max(0, at - 1 / FPS))));
  return { stateAt, draw, close: () => browser.close() };
}

async function compose(take, edit, clock) {
  const { stateAt, draw, close } = await composer(take, edit, clock);
  const picture = join(work, 'picture.mp4');
  const ffmpeg = spawn('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '14', '-preset', 'veryfast', picture], { stdio: ['pipe', 'inherit', 'inherit'] });
  const exited = new Promise((resolve) => ffmpeg.once('exit', resolve));
  let key = null;
  let jpeg = null;
  for (let n = 0; n < Math.round(clock.length * FPS); n++) {
    const state = stateAt(n / FPS);
    // A frame like the last one (a hold) is the same picture: drawn once.
    if (canon(state) !== key) {
      key = canon(state);
      jpeg = await draw(state);
    }
    if (!ffmpeg.stdin.write(jpeg)) await new Promise((resolve) => ffmpeg.stdin.once('drain', resolve));
  }
  ffmpeg.stdin.end();
  await close();
  if ((await exited) !== 0) throw new Error('ffmpeg failed to encode the picture');
  return picture;
}

// Voice into the same cache the media builder reads; it also uses the same scheduling functions.
const voiceArgs = clip.voiceSpeed === undefined ? [] : ['--speed', String(clip.voiceSpeed)];
const cache = join(work, 'build-cache');
const run = (args) => {
  const result = spawnSync(python, args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${args[0]} failed (${result.status})`);
  return result.stdout;
};
function spoken() {
  writeFileSync(join(work, 'narration.json'), JSON.stringify({ segments: clip.narration }, null, 2));
  return JSON.parse(run([join(HERE, 'vo_timing.py'), cache, join(work, 'narration.json'), '--lengths', ...voiceArgs]));
}
function voice(clock) {
  writeFileSync(join(work, 'timeline.json'), JSON.stringify({ markers: clock.markers }, null, 2));
  return JSON.parse(run([join(HERE, 'vo_timing.py'), cache, join(work, 'narration.json'), join(work, 'timeline.json'),
    String(clock.length), String(clock.length), String(clip.initialSilence ?? 0.8), ...voiceArgs]));
}

// The beats (what the voice needs, what the picture needs at the least, how long each lasts and how its footage
// plays), then each voice-over line against its beat, flagged where the voice lands late on its picture, spills into
// the next beat or past the clip, or the builder will refuse it (a subtitle line over 42 characters, or over 20
// characters a second), where a beat can't fit a fixed duration, and if the builder would change any speed.
function timingReport(timing, clock) {
  const end = clock.length - 0.25; // the builder's own limit for the last cue (build_demo.py: target - 0.2)
  const s = (x) => x.toFixed(1);
  const beatRows = clock.beats.map((beat) => {
    const parts = {};
    for (const p of beat.pieces) {
      if (p.kind === 'cut' || p.kind.startsWith('hold:') || p.kind === 'read') continue;
      parts[p.kind] = (parts[p.kind] ?? [0, 0]).map((v, i) => v + (i ? p.out : p.b - p.a));
    }
    const plays = Object.entries(parts).map(([kind, [a, b]]) => `${kind} ${s(a)}→${s(b)}`);
    if (beat.read) plays.push(`read ${s(beat.read)} x${beat.readRate.toFixed(2)}`);
    plays.push(`${beat.holds.some((h) => h.end) ? 'last frame held' : `${beat.holds.length} hold${beat.holds.length > 1 ? 's' : ''}`} ${s(beat.holds.reduce((sum, h) => sum + h.out, 0))}`);
    return `  ${beat.name.padEnd(11)} ${s(beat.target).padStart(5)} ${s(beat.min).padStart(7)} ${s(beat.length).padStart(6)}   ${plays.join(', ')}${beat.cantFit ? '  !! can\u2019t fit' : ''}`;
  });
  let cueFlags = 0;
  const rows = timing.lines.map((line, i) => {
    const text = clip.narration[i].text;
    const next = timing.lines.slice(i + 1).find((l) => l.anchor !== null);
    const to = next ? next.anchor : clock.length;
    const flags = [];
    if (line.anchor !== null && line.start > Math.max(line.anchor + 0.5, (clip.initialSilence ?? 0.8) + 0.01)) flags.push(`starts ${(line.start - line.anchor).toFixed(1)} s after its picture`);
    if (next && line.end > to + 0.01) flags.push(`spills ${(line.end - to).toFixed(1)} s into "${next.marker}"`);
    if (line.end > end) flags.push(`runs ${(line.end - end).toFixed(1)} s past the clip`);
    for (const row of text.split('\n')) if (row.length > 42) flags.push(`subtitle line of ${row.length} characters: "${row}"`);
    const cps = text.replace(/\s+/g, ' ').length / (line.end - line.start);
    if (cps > 20) flags.push(`${cps.toFixed(1)} characters a second`);
    if (line.length < 5 / 6 || line.length > 7) flags.push('cue outside 0.83–7 s');
    if (flags.length) cueFlags++;
    const beat = line.anchor === null ? '(follows)'.padEnd(11) : `${line.anchor.toFixed(1).padStart(5)}–${to.toFixed(1).padEnd(5)}`;
    return `  ${String(i + 1).padStart(2)}  ${(line.marker ?? '').padEnd(10)} ${beat}  ${line.length.toFixed(1).padStart(4)} s   ${line.start.toFixed(1).padStart(5)}–${line.end.toFixed(1).padEnd(5)}  ${flags.length ? `!! ${flags.join('; ')}` : 'ok'}\n` +
      `      ${text.replace(/\n/g, ' / ')}`;
  });
  const speeds = [timing.videoSpeed !== 1 && `the builder would speed the picture up x${timing.videoSpeed.toFixed(3)}`,
    timing.audioSpeed !== 1 && `the builder would speed the voice up x${timing.audioSpeed.toFixed(3)}`].filter(Boolean);
  const flagged = cueFlags + (timing.error ? 1 : 0) + clock.flags.length + speeds.length;
  const report = [`voice-over of ${id}: ${s(clock.length)} s clip (${clip.duration ? 'fixed duration' : 'as long as its beats'}), picture x${timing.videoSpeed.toFixed(2)}, voice x${timing.audioSpeed.toFixed(2)}`,
    '  beat        voice  picture  length   how the footage plays (take s → clip s)',
    ...beatRows,
    ...clock.flags.map((flag) => `  !! ${flag}`),
    '   #  marker      beat (s)     spoken  plays (s)',
    ...rows,
    timing.error ? `  !! ${timing.error}` : null,
    ...speeds.map((flag) => `  !! ${flag}`),
    `timing: ${flagged ? `${flagged} flagged` : 'every line fits its beat'}`].filter(Boolean).join('\n');
  return { report, flagged };
}

// Mix voice and subtitles on a picture exactly as long as the clip.
function build(picture, length) {
  const output = join(work, `${id}.mp4`);
  const result = spawnSync(python, [join(HERE, 'build_demo.py'), '--raw', picture, '--plan', join(work, 'narration.json'),
    '--timeline', join(work, 'timeline.json'), '--output', output, '--duration', String(length),
    '--pacing', 'tight', '--initial-silence', String(clip.initialSilence ?? 0.8), '--work-dir', cache, '--also-mkv', ...voiceArgs], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`build_demo.py failed (${result.status})`);
  copyFileSync(output, join(out, `${id}.mp4`));
  copyFileSync(output.replace(/\.mp4$/, '.srt'), join(out, `${id}.srt`));
  // The same picture and voice without burned subtitles (the MKV's own tracks), for pages that draw their own.
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', output.replace(/\.mp4$/, '.mkv'), '-map', '0:v', '-map', '0:a',
    '-c', 'copy', '-movflags', '+faststart', join(out, `${id}.clean.mp4`)]);
}

// One PNG for approval before the full render: a frame per voice-over line (in the middle of it), its time and words,
// and the last frame (it should be wide).
async function storyboard(take, edit, clock, timing) {
  const { stateAt, draw, close } = await composer(take, edit, clock);
  const clipTime = (t) => Math.min(clock.length - 1 / FPS, t);
  const beats = timing.lines.map((line, i) => ({ t: (line.start + line.end) / 2, label: `${line.start.toFixed(1)}–${line.end.toFixed(1)} s`, text: clip.narration[i].text }));
  beats.push({ t: clock.length, label: `${clock.length.toFixed(1)} s, the end`, text: '' });
  const tiles = [];
  for (const beat of beats) tiles.push({ ...beat, src: `data:image/jpeg;base64,${(await draw(stateAt(clipTime(beat.t)))).toString('base64')}` });
  await close();
  const esc = (t) => t.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]).replace(/\n/g, '<br>');
  const html = `<body style="margin: 0; padding: 24px; background: #f1f1f1; font: 15px/1.35 Inter, -apple-system, sans-serif; color: #303030">
    <div style="font-size: 20px; font-weight: 600; margin-bottom: 16px">${esc(id)} · ${clock.length.toFixed(1)} s</div>
    <div id="grid" style="display: grid; grid-template-columns: repeat(3, 460px); gap: 20px">${tiles.map((tile) => `
      <figure style="margin: 0"><img src="${tile.src}" style="width: 460px; display: block; border-radius: 6px; box-shadow: 0 1px 3px rgb(0 0 0 / 20%)">
      <figcaption style="margin-top: 8px"><b>${tile.label}</b><br>${esc(tile.text)}</figcaption></figure>`).join('')}</div></body>`;
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 3 * 460 + 2 * 20 + 48, height: 400 } });
  await page.setContent(html);
  const file = join(out, `${id}.storyboard.png`);
  await page.screenshot({ path: file, fullPage: true });
  await browser.close();
  return file;
}

try {
  const started = Date.now();
  const take = JSON.parse(readFileSync(join(takeDir, 'take.json'), 'utf8'));
  console.log(`take: ${takeDir} (filmed ${take.filmed})`);
  const recorded = take.viewport ?? VIEWPORT;
  if (recorded.width !== viewport.width || recorded.height !== viewport.height) throw new Error('viewport differs from the take: film again');
  const edit = plan(take);
  const clock = clockOf(take, edit, spoken());
  for (const tr of edit.transitions) console.log(`transition: step ${tr.step} ${tr.kind} at ${clock.toOutput(tr.at).toFixed(2)} s`);
  // The time map, for a look: output segments {o, len, s (take seconds), v (speed; 0 a held frame), cut}.
  writeFileSync(join(work, 'timemap.json'), JSON.stringify(clock.segs.map(({ o, len, s, v, cut }) => ({ o: +o.toFixed(3), len: +len.toFixed(3), s: +s.toFixed(3), v: +v.toFixed(3), cut }))));
  const timing = voice(clock);
  const { report, flagged } = timingReport(timing, clock);
  console.log(report);
  if (mode === '--timing') process.exit(0);
  if (mode === '--storyboard') {
    console.log(`storyboard: ${await storyboard(take, edit, clock, timing)}`);
    process.exit(0);
  }
  if (flagged) throw new Error('the timing check flags the clip (above): fix it before the render');
  const picture = await compose(take, edit, clock);
  const composed = Date.now();
  build(picture, clock.length);
  const seconds = (ms) => (ms / 1000).toFixed(1);
  console.log(`clip: ${join(out, `${id}.mp4`)} (${ffprobe(join(out, `${id}.mp4`)).toFixed(3)} s), ${id}.clean.mp4, ${id}.srt`);
  console.log(`edit: ${clock.length.toFixed(1)} s of a ${take.length.toFixed(1)} s take; picture ${seconds(composed - started)} s, voice and build ${seconds(Date.now() - composed)} s`);
} catch (error) {
  console.error(`error: ${error.message}`);
  process.exit(1);
}

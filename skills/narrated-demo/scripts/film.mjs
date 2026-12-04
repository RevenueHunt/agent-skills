#!/usr/bin/env node
// Film a wide 2x CDP screencast and log frames, actions, element boxes, pointer, waits and edit marks in take.json.
// Nothing is painted into the live page. edit.mjs makes the camera, titles, pointer, voice and captions from the take.
// See references/screen-demo.md for CLI, log layout, and the shot-list format.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { isEditStep, lintSteps, VIEWPORT } from './camera.mjs';
import { options, readClip, sameRequestBody, shotUrl } from './rig.mjs';

const BEAT = 450; // ms after each action before the next step
const HOLD = 250; // ms filmed for each hold step: the edit pass makes it as long as the beat needs
// Chrome's screencast sends frames at the view's size in device pixels only with a real device scale factor (an
// emulated one alone gives 1440x900 frames), so both.
const SCALE_ARGS = ['--force-device-scale-factor=2'];

const runFile = promisify(execFile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Apply local decorations before page scripts, without adding document nodes. Top-level documents only: an embedded
// frame on a matching host keeps its own look.
async function inject(context, rules) {
  for (const { hosts, css, js } of rules ?? []) {
    const style = css ? `const sheet = new CSSStyleSheet(); sheet.replaceSync(${JSON.stringify(readFileSync(css, 'utf8'))});
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];` : '';
    await context.addInitScript(`(() => { if (window !== window.top || !(new RegExp(${JSON.stringify(hosts)})).test(location.hostname)) return;
      ${style}
${js ? readFileSync(js, 'utf8') : ''}
})();`);
  }
}

// The page's visible controls in every frame, shadow roots included: [frame] tag[role] "text" -> href @x,y. With a
// selector, those sharing a word with it come first.
async function controls(page, selector = '') {
  const found = [];
  for (const frame of page.frames()) {
    const label = frame === page.mainFrame() ? '' : `[${frame.name() || new URL(frame.url() || 'about:blank').hostname || 'frame'}] `;
    const list = await frame.evaluate(() => {
      const out = [];
      const interactive = 'a[href], button, input, select, textarea, summary, label, ' +
        '[role=button], [role=link], [role=tab], [role=menuitem], [role=option], [role=checkbox], [role=radio], [role=switch], [role=textbox]';
      const walk = (root) => {
        for (const el of root.querySelectorAll('*')) {
          if (el.matches(interactive)) {
            const r = el.getBoundingClientRect();
            if (r.width && r.height && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth) {
              const field = el.matches('input, textarea, select, [role=textbox], [contenteditable]');
              const text = (el.getAttribute('aria-label') || (field ? el.labels?.[0]?.innerText : el.innerText) ||
                el.getAttribute('name') || el.getAttribute('placeholder') || el.getAttribute('title') ||
                el.getRootNode().host?.getAttribute('aria-label') || (!field && el.getRootNode().host?.innerText) || '')
                .trim().replace(/\s+/g, ' ').slice(0, 70);
              out.push({ tag: el.tagName.toLowerCase(), role: el.getAttribute('role') ?? '', text, href: el.getAttribute('href') ?? '', x: Math.round(r.x), y: Math.round(r.y) });
            }
          }
          if (el.shadowRoot) walk(el.shadowRoot);
        }
      };
      walk(document);
      return out;
    }).catch(() => []);
    for (const c of list) found.push(`${label}${c.tag}${c.role ? `[${c.role}]` : ''} "${c.text}"${c.href ? ` -> ${c.href}` : ''} @${c.x},${c.y}`);
  }
  const lines = [...new Set(found)];
  const ignore = new Set(['text', 'visible', 'true', 'button', 'role', 'name', 'nth', 'has', 'css', 'internal', 'control', 'enter', 'frame', 'iframe']);
  const words = (selector.match(/[\p{L}]{3,}/gu) ?? []).map((w) => w.toLowerCase()).filter((w) => !ignore.has(w));
  const score = (line) => words.filter((w) => line.toLowerCase().includes(w)).length;
  return lines.map((line, i) => [score(line), i, line]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map(([, , line]) => line);
}

// What a step failing leaves for the retake: the page and its controls.
async function leaveFailure(work, page, selector) {
  await page.screenshot({ path: join(work, 'failed.png') }).catch(() => {});
  const list = await controls(page, selector).catch(() => []);
  writeFileSync(join(work, 'failed.txt'), `${page.url()}\n${list.join('\n')}\n`);
  console.error(`page: ${page.url()}\ncontrols (${join(work, 'failed.txt')}):\n  ${list.slice(0, 25).join('\n  ')}`);
}

async function film(clip, out, work, takeDir, mode, sourceDir) {
  lintSteps(clip.steps, clip.closeZoomed);
  const check = mode === '--check';
  const save = mode === '--save-replay';
  if (save && !clip.replay) throw new Error('--save-replay needs a replay glob in the shot list');
  // A check drops glides and camera time and caps the short beats and holds.
  const time = check ? { find: 8_000, wait: 10_000, reply: 45_000, load: 20_000 } : { find: 30_000, wait: 240_000, reply: 240_000, load: 90_000 };
  const pause = (ms) => sleep(check ? Math.min(ms, 300) : ms);
  const viewport = clip.viewport;
  const browser = clip.cdp ? await chromium.connectOverCDP(clip.cdp) : await chromium.launch({ args: SCALE_ARGS });
  try {
    const storageState = clip.storageState ?? (clip.cdp ? await browser.contexts()[0]?.storageState({ indexedDB: true }) : undefined);
    const context = await browser.newContext({ viewport, deviceScaleFactor: 2, locale: clip.locale, storageState,
      serviceWorkers: clip.replay ? 'block' : undefined });
    await inject(context, clip.inject);
    const page = await context.newPage();
    const t0 = Date.now();
    const now = () => (Date.now() - t0) / 1000;
    const replayFile = join(out, 'replays', `${clip.id}.json`);
    const replay = clip.replay && await routeReplay(context, clip.replay, clip.replayIgnore, replayFile, save, check, now);
    // Also carry parameters into HTTP document navigations made by links or forms. Keep the final URL visible to JS.
    if (clip.params && /^https?:/.test(clip.base)) {
      const origin = new URL(clip.base).origin;
      await page.route((url) => url.origin === origin, (route) => {
        const request = route.request();
        const url = request.isNavigationRequest() && shotUrl(clip.base, request.url(), clip.params);
        return url && url !== request.url() ? route.fulfill({ status: 307, headers: { location: url } }) : route.fallback();
      });
    }
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) errors.push(message.text().split('\n')[0]);
    });

    // The recording: Chrome's screencast, one JPEG per changed frame, timed by the frame's own timestamp.
    const frames = [];
    const cdp = await context.newCDPSession(page);
    if (!check) cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
      cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
      const file = `frames/${String(frames.length).padStart(5, '0')}.jpg`;
      frames.push([+(metadata.timestamp - t0 / 1000).toFixed(4), file]);
      writeFileSync(join(takeDir, file), Buffer.from(data, 'base64'));
    });
    const screencast = async () => {
      if (check) return;
      await cdp.send('Page.stopScreencast').catch(() => {});
      await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: 2 * viewport.width, maxHeight: 2 * viewport.height });
    };
    await screencast();

    const inFrame = (step) => clip.frame && !step.top;
    const findAll = (selector, step) => (inFrame(step) ? page.frameLocator(clip.frame).locator(selector) : page.locator(selector));
    const find = (selector, step) => findAll(selector, step).first();
    // What a selector matches now, for the check's report: count, the first one's visibility and text.
    const matched = async (selector, step) => {
      const all = findAll(selector, step);
      const count = await all.count().catch(() => 0);
      if (!count) return 'no match';
      const visible = await all.first().isVisible().catch(() => false);
      const text = await all.first().evaluate((el) => {
        const field = el.matches('input, textarea, select, [role=textbox], [contenteditable]');
        return (el.getAttribute('aria-label') || (field ? el.labels?.[0]?.innerText : el.innerText || el.textContent) ||
          el.getAttribute('name') || el.getAttribute('placeholder') || el.getAttribute('title') || '').trim().replace(/\s+/g, ' ');
      }).catch(() => '');
      return `${count} match${count > 1 ? 'es' : ''}, ${visible ? 'visible' : 'hidden'}${text ? `, "${text.slice(0, 50)}"` : ''}`;
    };
    // Every element the shot list names, with the step's top flag: their boxes are logged after each action.
    const named = new Map();
    for (const step of clip.steps) {
      for (const key of ['click', 'type', 'hover', 'scroll', 'scrollInside', 'wait', 'zoom']) {
        if (typeof step[key] === 'string') named.set(`${step.top ? 'top:' : ''}${step[key]}`, { selector: step[key], top: !!step.top });
      }
    }
    for (const selector of [...(clip.focus ?? []), ...(clip.pin ?? [])]) named.set(selector, { selector, top: false });
    // An element's box in CSS px of the wide take; elements styled display: contents get the box of what they hold.
    const boxOf = async (selector, step) => {
      const box = await find(selector, step).evaluateAll((els) => {
        const el = els[0];
        if (!el) return null;
        let r = el.getBoundingClientRect();
        if (!r.width) {
          const range = document.createRange();
          range.selectNodeContents(el);
          r = range.getBoundingClientRect();
        }
        return r.width && r.height ? { x: r.x, y: r.y, width: r.width, height: r.height } : null;
      }).catch(() => null);
      if (!box || !inFrame(step)) return box;
      const frame = await page.locator(clip.frame).evaluateAll(([el]) => {
        if (!el) return null;
        const rect = el.getBoundingClientRect();
        return { x: rect.x + el.clientLeft, y: rect.y + el.clientTop };
      });
      return frame && { ...box, x: frame.x + box.x, y: frame.y + box.y };
    };
    const snapshot = async () => {
      const boxes = {};
      for (const [key, { selector, top }] of named) {
        const box = await boxOf(selector, { top });
        if (box) boxes[key] = Object.fromEntries(Object.entries(box).map(([k, v]) => [k, +v.toFixed(1)]));
      }
      return boxes;
    };

    const actions = [];
    const cuts = [];
    const waits = [];
    let navigated = false; // the step changed the main frame's URL
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) navigated = true;
    });
    const pointer = [];
    const presses = [];
    let at = { x: viewport.width * 0.62, y: viewport.height * 0.62 };
    pointer.push([0, at.x, at.y]);
    // The pointer eases to a target in about half a second, like a hand would; the path is logged for the edit pass,
    // which draws it. The real mouse only jumps to the target as the drawn one arrives: moved along the path, it would
    // hover everything it crossed, flashing unrelated hover states in the take.
    let targetBox;
    let glided = null; // [from, to] of the last glide
    const glide = async (locator, step) => {
      await locator.waitFor({ state: 'visible', timeout: time.find });
      if (check) pointedAt = await matched(step.click ?? step.type ?? step.hover, step); // before the click changes it
      // Pressed where it is once it holds still (a list scrolling to a selected row, a panel sliding in), as a hand would.
      await locator.scrollIntoViewIfNeeded({ timeout: time.find });
      let box = null;
      for (let tries = 0; tries < 20; tries++) {
        const before = JSON.stringify(box);
        box = await boxOf(step.click ?? step.type ?? step.hover, step);
        if (box && JSON.stringify(box) === before) break;
        await sleep(100);
      }
      if (!box) throw new Error('no box to point at');
      targetBox = box;
      const to = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const from = now();
      for (let i = check ? 24 : 1; i <= 24; i++) {
        const k = i / 24;
        const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
        const p = { x: at.x + (to.x - at.x) * e, y: at.y + (to.y - at.y) * e };
        if (i === 24) await page.mouse.move(p.x, p.y);
        pointer.push([+now().toFixed(3), +p.x.toFixed(1), +p.y.toFixed(1)]);
        if (!check) await sleep(12);
      }
      at = to;
      glided = [+from.toFixed(3), +now().toFixed(3)];
    };
    // Until a value (a scroll position) stops changing: when it last changed, take seconds.
    const settle = async (read) => {
      let last = await read();
      let changed = now();
      for (let still = 0, i = 0; still < 3 && i < 60; i++) {
        await sleep(50);
        const value = await read();
        if (value === last) still++;
        else [last, changed, still] = [value, now(), 0];
      }
      return changed;
    };
    const press = async (down) => {
      presses.push([+now().toFixed(3), down ? 'down' : 'up']);
      await (down ? page.mouse.down() : page.mouse.up());
    };
    // Waits for a selector; past its first `keep` seconds the wait plays faster in the edit pass.
    const waitFor = async (locator, keep = 0.6, kind = 'wait', timeout = time[kind]) => {
      const from = now();
      const visible = locator.waitFor({ state: 'visible', timeout });
      await (replay ? Promise.race([visible, replay.failure]) : visible);
      const to = now();
      if (to - from > keep + 0.1) waits.push([+(from + keep).toFixed(3), +to.toFixed(3), navigated ? 'load' : kind]);
    };

    const checkStarted = Date.now();
    let pointedAt = null;
    const marks = [];
    let editOnlyChapters = 0;
    for (const [index, step] of clip.steps.entries()) try {
      // Chapters don't change the take or the indices of its existing edit marks.
      if (step.chapter !== undefined) {
        editOnlyChapters++;
        continue;
      }
      const start = now();
      let release;
      let typing;
      let scrolling;
      glided = null;
      targetBox = undefined;
      navigated = false;
      if (step.run !== undefined) {
        const [command, ...args] = step.run;
        const { stdout } = await runFile(resolve(sourceDir, command), args, { cwd: sourceDir });
        process.stdout.write(stdout);
        cuts.push([start, now()]);
      } else if (step.goto) {
        await page.goto(shotUrl(clip.base, step.goto, clip.params), { waitUntil: 'domcontentloaded', timeout: time.load });
        await screencast(); // a navigation may swap the page's renderer
        if (step.wait) await find(step.wait, step).waitFor({ state: 'visible', timeout: time.load });
        await sleep(check ? 300 : 800); // fonts, images and late layout
        waits.push([+start.toFixed(3), +now().toFixed(3), 'load']);
      } else if (step.click) {
        const target = find(step.click, step);
        await glide(target, step);
        await pause(150);
        await press(true);
        await pause(step.cut ? 140 : 90);
        release = now();
        await press(false);
        if (step.cut) {
          await pause(step.cut * 1000);
          cuts.push([release, now()]);
        }
        if (step.wait) await waitFor(find(step.wait, step), step.keep, 'reply');
        else if (!step.cut) await pause(BEAT);
      } else if (step.type) {
        const field = find(step.type, step);
        await glide(field, step);
        await press(true);
        await pause(90);
        await press(false);
        const from = now();
        await field.pressSequentially(step.text, { delay: check ? 0 : 55 });
        typing = [+from.toFixed(3), +now().toFixed(3)];
        await pause(BEAT);
      } else if (step.press) {
        targetBox = await boxOf(':focus', step) ?? undefined;
        await page.keyboard.press(step.press);
        if (step.wait) await waitFor(find(step.wait, step), step.keep, 'reply');
        else await pause(BEAT);
      } else if (step.hover) {
        await glide(find(step.hover, step), step);
      } else if (step.scroll) {
        const target = find(step.scroll, step);
        await target.evaluate((el, [block, behavior]) => el.scrollIntoView({ behavior, block }), [step.block ?? 'center', check ? 'instant' : 'smooth'], { timeout: time.find });
        scrolling = [+start.toFixed(3), +(await settle(() => boxOf(step.scroll, step).then((b) => b?.y))).toFixed(3)];
        await pause(HOLD);
      } else if (step.scrollInside) {
        const box = find(step.scrollInside, step);
        await box.evaluate((el) => el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' }), null, { timeout: time.find });
        scrolling = [+start.toFixed(3), +(await settle(() => box.evaluate((el) => el.scrollTop))).toFixed(3)];
        await pause(HOLD);
      } else if (step.wait) {
        await waitFor(find(step.wait, step), step.keep);
      } else if (step.hold !== undefined) {
        await pause(HOLD);
      } else if (step.zoom !== undefined) {
        // The camera needs the element's box at this point of the take.
        if (check && typeof step.zoom === 'string' && !(await find(step.zoom, step).count())) throw new Error(`nothing to zoom on: ${step.zoom} matches nothing here`);
        await pause((step.ms ?? 900) + 150); // footage for the camera's move
      } else if (!isEditStep(step)) {
        throw new Error(`unknown step ${JSON.stringify(step)}`);
      }
      if (index === editOnlyChapters && step.run === undefined) cuts.push([0, now()]); // a blank page and the first load
      if (check) {
        const named = ['click', 'type', 'hover', 'scroll', 'scrollInside', 'wait', 'zoom'].filter((key) => typeof step[key] === 'string');
        const what = named.length ? (await Promise.all(named.map(async (key) => `${key} ${step[key]} -> ${['click', 'type', 'hover'].includes(key) ? pointedAt : await matched(step[key], step)}`))).join('; ') : '';
        const kind = Object.keys(step)[0];
        if (what || !['hold', 'marker', 'title', 'card'].includes(kind)) console.log(`  ok  step ${index + 1} ${what || `${kind} ${JSON.stringify(step[kind])}`}`);
        continue;
      }
      if (isEditStep(step)) {
        const paused = step.hold !== undefined || step.zoom !== undefined;
        marks.push({ index: index - editOnlyChapters, t: +start.toFixed(3), ...(paused && { to: +now().toFixed(3) }), ...(step.marker && { marker: step.marker }) });
        continue;
      }
      const end = now();
      actions.push({ index, step, start: +start.toFixed(3), end: +end.toFixed(3), navigated, url: page.url(), release: release && +release.toFixed(3),
        glide: glided ?? undefined, targetBox, typing, scrolling, boxes: await snapshot() });
      // The boxes are read off camera: what they took is cut, so the footage keeps the step's own rhythm.
      cuts.push([end, now()]);
    } catch (error) {
      const selector = ['click', 'type', 'hover', 'scroll', 'scrollInside', 'wait', 'zoom', 'goto'].map((key) => step[key]).find((v) => typeof v === 'string') ?? '';
      if (check && selector && !step.goto) console.error(`FAIL step ${index + 1}: ${selector} -> ${await matched(selector, step)}`);
      await leaveFailure(work, page, selector);
      if (replay?.error) throw new Error(`step ${index + 1}: ${replay.error}`);
      throw new Error(`step ${index + 1} ${JSON.stringify(step)}: ${error.message.split('\n')[0]} (${join(work, 'failed.png')})`);
    }
    if (replay?.error || errors.some((e) => /hydrat/i.test(e))) {
      await leaveFailure(work, page);
      throw new Error(replay?.error ?? 'hydration error: injected code may have changed the document before hydration');
    }
    if (check) {
      await context.close();
      console.log(`check: pass, ${clip.steps.length} steps in ${((Date.now() - checkStarted) / 1000).toFixed(1)} s${errors.length ? `; page errors: ${errors.join(' | ')}` : ''}`);
      return;
    }
    await sleep(300);
    const length = now();
    await cdp.send('Page.stopScreencast').catch(() => {});
    await context.close();
    if (replay?.error) throw new Error(replay.error);
    console.log(`take: ${frames.length} frames over ${length.toFixed(1)} s, page errors: ${errors.length ? errors.join(' | ') : 'none'}`);
    if (!frames.length) throw new Error('Chrome sent no screencast frames');
    if (save) {
      mkdirSync(dirname(replayFile), { recursive: true });
      writeFileSync(replayFile, `${JSON.stringify({ responses: replay.responses }, null, 1)}\n`);
      console.log(`replay: saved ${replay.responses.length} responses to ${replayFile}`);
    }
    writeFileSync(join(takeDir, 'take.json'), JSON.stringify({ id: clip.id, filmed: new Date().toISOString(), scale: 2, viewport,
      length, frames, actions, marks, pointer, presses, cuts, waits, replies: replay?.times ?? [], errors }, null, 1));
    // `latest` moves to the new take in one step (a link renamed over the old one).
    const link = join(work, `${basename(takeDir)}.latest`);
    symlinkSync(join('takes', basename(takeDir)), link);
    renameSync(link, join(work, 'latest'));
    console.log(`take: ${takeDir} (latest)`);
  } finally {
    await browser.close();
  }
}

// Save requests and responses (binary bodies too) in request order. A replay does not send those requests.
async function routeReplay(context, glob, ignore, file, save, check, now) {
  if (!save && !existsSync(file)) return null;
  let fail;
  const failure = new Promise((_, reject) => { fail = reject; });
  failure.catch(() => {}); // The route can fail between selector waits.
  const replay = { responses: save ? [] : JSON.parse(readFileSync(file, 'utf8')).responses, times: [], error: null, failure };
  if (!save) console.log(`replay: ${replay.responses.length} responses from ${file}`);
  let n = 0;
  await context.route(glob, async (route) => {
    const i = n++;
    const sent = now();
    const started = Date.now();
    try {
      const req = route.request();
      const request = { method: req.method(), url: req.url(), requestBody: req.postDataBuffer()?.toString('base64') ?? null };
      if (save) {
        const response = await route.fetch({ maxRedirects: 0 });
        const body = await response.body();
        const headers = response.headers();
        // Playwright gives us the decoded body; these wire headers no longer describe it.
        for (const key of ['content-encoding', 'content-length', 'transfer-encoding']) delete headers[key];
        replay.responses[i] = { ...request, status: response.status(), headers, ms: Date.now() - started, body: body.toString('base64') };
        await route.fulfill({ status: response.status(), headers, body });
      } else {
        const saved = replay.responses[i];
        if (!saved || saved.method !== request.method || saved.url !== request.url || !sameRequestBody(saved.requestBody, request.requestBody, ignore)) {
          throw new Error(`request ${i + 1} (${request.method} ${request.url}) does not match the saved request; record again with --save-replay`);
        }
        await sleep(check ? 0 : saved.ms);
        await route.fulfill({ status: saved.status, headers: saved.headers, body: Buffer.from(saved.body, 'base64') });
      }
      replay.times.push([+sent.toFixed(3), +now().toFixed(3)]);
    } catch (error) {
      replay.error ??= `replay: ${error.message}`;
      fail(new Error(replay.error));
      await route.abort().catch(() => {});
    }
  });
  return replay;
}

// With a shot list, the page opens as a take would see it: its browser (cdp), saved login, decorations, locale, viewport
// and params; a path resolves against its base.
async function probe(target, work, clip) {
  const url = new URL(clip ? shotUrl(clip.base, target, clip.params) : target);
  mkdirSync(work, { recursive: true });
  const browser = clip?.cdp ? await chromium.connectOverCDP(clip.cdp) : await chromium.launch();
  try {
    const storageState = clip?.storageState ?? (clip?.cdp ? await browser.contexts()[0]?.storageState({ indexedDB: true }) : undefined);
    const context = await browser.newContext({ viewport: clip?.viewport ?? VIEWPORT, locale: clip?.locale ?? 'en-US', storageState });
    await inject(context, clip?.inject);
    const page = await context.newPage();
    await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await sleep(1000);
    const slug = `${url.hostname}${url.pathname}`.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(-80) || 'page';
    const list = await controls(page);
    await page.screenshot({ path: join(work, `${slug}.png`) });
    writeFileSync(join(work, `${slug}.txt`), `${page.url()}\n${list.join('\n')}\n`);
    console.log(`probe: ${page.url()}\n${join(work, `${slug}.png`)}\ncontrols (${list.length}):\n  ${list.join('\n  ')}`);
  } finally {
    await browser.close();
  }
}

let takeDir;
try {
  const [first, ...args] = process.argv.slice(2);
  if (first === 'probe' && args[0] && !args[0].startsWith('--')) {
    const [url, ...rest] = args;
    const at = rest.indexOf('--shot-list');
    const list = at >= 0 ? rest.splice(at, 2)[1] : undefined;
    if (at >= 0 && !list) throw new Error('--shot-list needs a path');
    const { out } = options(rest, [], 'outputs');
    await probe(url, join(out, 'work', 'probe'), list && readClip(list));
  } else if (first && !first.startsWith('--') && first !== 'probe') {
    const { out, mode } = options(args, ['--check', '--save-replay']);
    const clip = readClip(first);
    const work = join(out, 'work', clip.id);
    if (mode === '--check') mkdirSync(work, { recursive: true });
    else {
      const stamp = new Date().toISOString().replace(/[-:]/g, '');
      takeDir = join(work, 'takes', `${stamp}-${process.pid}`);
      mkdirSync(join(takeDir, 'frames'), { recursive: true });
    }
    await film(clip, out, work, takeDir, mode, dirname(resolve(first)));
  } else {
    throw new Error('usage: node film.mjs <shot-list.json> --out <dir> [--check | --save-replay] | probe <url> [--shot-list <path>] [--out <dir>]');
  }
} catch (error) {
  if (takeDir && existsSync(takeDir)) renameSync(takeDir, `${takeDir}-failed`);
  console.error(`error: ${error.message}`);
  process.exitCode = 1;
}

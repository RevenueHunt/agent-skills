import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { lintSteps, regionFor } from '../scripts/camera.mjs';
import { options, readClip, sameRequestBody, shotUrl } from '../scripts/rig.mjs';

function shot(t, extra) {
  const dir = mkdtempSync(join(tmpdir(), 'shot-list-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'sample.json');
  writeFileSync(file, JSON.stringify({ steps: [{ goto: './index.html' }], narration: [{ text: 'This is a sample.' }], ...extra }));
  return { dir, file };
}

test('shot-list defaults and local paths are relative to the JSON file', (t) => {
  const { dir, file } = shot(t, { base: './index.html' });
  const clip = readClip(file);
  assert.equal(clip.id, 'sample');
  assert.equal(clip.mode, 'promo');
  assert.equal(clip.base, pathToFileURL(join(dir, 'index.html')).href);
  assert.equal(clip.locale, 'en-US');
  assert.deepEqual(clip.viewport, { width: 1440, height: 900 });
});

test('portable browser options and same-origin query parameters', (t) => {
  const { dir, file } = shot(t, {
    base: 'https://example.test/start/', params: '?preview=1', storageState: 'state.json', replay: '**/data', replayIgnore: ['takeId'],
    inject: [{ hosts: '^example\\.test$', css: 'overlay.css', js: 'setup.js' }],
    cdp: 'http://127.0.0.1:9222/', frame: 'iframe', locale: 'en-GB', viewport: { width: 800, height: 600 },
  });
  const clip = readClip(file);
  assert.equal(clip.replay, '**/data');
  assert.deepEqual(clip.replayIgnore, ['takeId']);
  assert.equal(clip.cdp, 'http://127.0.0.1:9222/');
  assert.equal(clip.frame, 'iframe');
  assert.equal(clip.locale, 'en-GB');
  assert.equal(clip.storageState, join(dir, 'state.json'));
  assert.equal(clip.inject[0].css, join(dir, 'overlay.css'));
  assert.equal(clip.inject[0].js, join(dir, 'setup.js'));
  assert.ok(new RegExp(clip.inject[0].hosts).test('example.test'));
  assert.equal(shotUrl(clip.base, 'show?q=2#state', clip.params), 'https://example.test/start/show?q=2&preview=1#state');
  assert.equal(shotUrl(clip.base, 'show?preview=1', clip.params), 'https://example.test/start/show?preview=1');
  assert.equal(shotUrl(clip.base, 'https://other.test/show?q=2', clip.params), 'https://other.test/show?q=2');
  assert.equal(regionFor(null, undefined, [], clip.viewport).w, 800);
});

test('replay matches JSON with per-take keys ignored at any depth, but not a changed question', () => {
  const encode = (json) => Buffer.from(json).toString('base64');
  const saved = encode('{"takeId":1,"question":"How?","context":[{"takeId":2,"hint":"Start here"}]}');
  const current = encode('{"question":"How?","context":[{"hint":"Start here","takeId":3}],"takeId":4}');
  const changed = encode('{"question":"Why?","context":[{"hint":"Start here","takeId":3}],"takeId":4}');
  assert.equal(sameRequestBody(saved, current, ['takeId']), true);
  assert.equal(sameRequestBody(saved, changed, ['takeId']), false);
});

test('bad shot-list options and excessive zoom fail before filming', (t) => {
  assert.throws(() => readClip(shot(t, { id: '../escape' }).file), /safe filename/);
  assert.throws(() => readClip(shot(t, { inject: [{ hosts: '(', css: 'style.css' }] }).file), /regular expression/);
  assert.throws(() => readClip(shot(t, { viewport: { width: 1441, height: 900 } }).file), /even integer/);
  assert.throws(() => readClip(shot(t, { mode: 'other' }).file), /promo or tutorial/);
  assert.throws(() => readClip(shot(t, { unsupported: true }).file), /unknown shot-list option/);
  assert.throws(() => readClip(shot(t, { replayIgnore: [42] }).file), /list of non-empty strings/);
  assert.throws(() => options(['--out', 'out', '--check', '--timing'], ['--check']), /unexpected argument/);
  assert.throws(() => lintSteps([{ zoom: '.example', scale: 2 }, { zoom: null }]), /past 1.9x/);
  assert.throws(() => lintSteps([{ zoom: '.example' }]), /ends zoomed in/);
  assert.doesNotThrow(() => lintSteps([{ run: ['./reset', 'one argument'] }]));
  assert.throws(() => lintSteps([{ run: ['./reset', 1] }]), /run needs/);
});

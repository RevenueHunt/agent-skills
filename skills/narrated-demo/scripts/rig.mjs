import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { VIEWPORT } from './camera.mjs';

export const HERE = dirname(fileURLToPath(import.meta.url));
const venv = join(HERE, '../.venv/bin/python');
export const python = process.env.PYTHON || (existsSync(venv) ? venv : 'python3');
export const ffprobe = (file) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' }));

export function options(args, modes, defaultOut) {
  let out;
  let mode;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out' && !out && args[i + 1] && !args[i + 1].startsWith('--')) out = args[++i];
    else if (!mode && modes.includes(args[i])) mode = args[i];
    else throw new Error(`unexpected argument: ${args[i]}`);
  }
  if (!(out ??= defaultOut)) throw new Error('--out <dir> is required');
  return { out: resolve(out), mode };
}

const fields = new Set(['id', 'mode', 'base', 'params', 'inject', 'storageState', 'cdp', 'frame', 'replay', 'replayIgnore', 'locale', 'viewport',
  'duration', 'voiceSpeed', 'typingSpeed', 'closeZoomed', 'initialSilence', 'focus', 'pin', 'narration', 'steps']);

export function readClip(file) {
  const clip = JSON.parse(readFileSync(file, 'utf8'));
  if (!clip || typeof clip !== 'object' || Array.isArray(clip)) throw new Error('shot list must be a JSON object');
  for (const key of Object.keys(clip)) if (!fields.has(key)) throw new Error(`unknown shot-list option: ${key}`);
  if (clip.mode === undefined) clip.mode = 'promo';
  if (!['promo', 'tutorial'].includes(clip.mode)) throw new Error('mode must be promo or tutorial');
  clip.id ??= basename(file, extname(file));
  if (typeof clip.id !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/i.test(clip.id)) throw new Error('id must be a safe filename');
  for (const key of ['base', 'params', 'storageState', 'cdp', 'frame', 'replay', 'locale']) {
    if (clip[key] !== undefined && (typeof clip[key] !== 'string' || !clip[key].trim())) throw new Error(`${key} must be a non-empty string`);
  }
  if (clip.replayIgnore !== undefined && (!Array.isArray(clip.replayIgnore) ||
    clip.replayIgnore.some((key) => typeof key !== 'string' || !key.trim()))) throw new Error('replayIgnore must be a list of non-empty strings');
  if (clip.base !== undefined) {
    clip.base = clip.base.startsWith('.') ? pathToFileURL(resolve(dirname(file), clip.base)).href : new URL(clip.base).href;
  }
  if (clip.params && !clip.base) throw new Error('params needs a base URL');
  if (clip.storageState) clip.storageState = resolve(dirname(file), clip.storageState);
  if (clip.inject !== undefined) {
    const isPath = (v) => typeof v === 'string' && !!v.trim();
    if (!Array.isArray(clip.inject) || clip.inject.some((r) => !r || typeof r.hosts !== 'string' || (!r.css && !r.js) ||
      Object.keys(r).some((key) => !['hosts', 'css', 'js'].includes(key)) ||
      ['css', 'js'].some((key) => r[key] !== undefined && !isPath(r[key])))) throw new Error('inject must list {hosts, css?, js?} entries with a CSS or JS file');
    clip.inject = clip.inject.map(({ hosts, css, js }) => ({
      hosts: new RegExp(hosts).source,
      css: css && resolve(dirname(file), css),
      js: js && resolve(dirname(file), js),
    }));
  }
  if (clip.viewport !== undefined && (!clip.viewport || Object.keys(clip.viewport).length !== 2 ||
    ['width', 'height'].some((key) => !Number.isInteger(clip.viewport[key]) || clip.viewport[key] <= 0 || clip.viewport[key] % 2))) {
    throw new Error('viewport must have positive, even integer width and height');
  }
  clip.viewport ??= VIEWPORT;
  clip.locale ??= 'en-US';
  if (!Array.isArray(clip.steps) || !clip.steps.length || !clip.steps.every((step) => step && typeof step === 'object' && !Array.isArray(step))) throw new Error('steps must be a non-empty list of objects');
  if (!Array.isArray(clip.narration) || !clip.narration.length) throw new Error('narration must be a non-empty list');
  return clip;
}

// Bodies in the replay file are base64 or null (no body). Older files without a request body must be re-recorded.
export function sameRequestBody(saved, current, ignore = []) {
  if (saved === undefined) return false;
  if (saved === current) return true;
  if (saved === null || current === null) return false;
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const parse = (body) => JSON.parse(decoder.decode(Buffer.from(body, 'base64')), function (key, value) {
    return !Array.isArray(this) && ignore.includes(key) ? undefined : value;
  });
  try {
    return isDeepStrictEqual(parse(saved), parse(current));
  } catch {
    return false; // Non-JSON bodies only match byte-for-byte (above).
  }
}

export function shotUrl(base, path, params) {
  const url = new URL(path, base);
  if (params && base) {
    const origin = new URL(base);
    if (url.origin === origin.origin && url.protocol === origin.protocol) {
      for (const [key, value] of new URLSearchParams(params)) {
        if (!url.searchParams.getAll(key).includes(value)) url.search += `${url.search ? '&' : '?'}${new URLSearchParams([[key, value]])}`;
      }
    }
  }
  return url.href;
}

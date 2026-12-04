# Narrated screen demos

For a promo, show a short path to a result. The shot list films one wide take at 2× device scale. The edit pass adds
camera crops, a pointer, titles, transitions, Kokoro voice and subtitles. Reword or reframe without repeating the
browser actions. Use a local fixture or disposable account, not personal tabs or real customer data.

## Workflow: check → film → storyboard → edit

Follow [setup](setup.md), then run these commands from the skill directory. The [bundled promo](../examples/promo.json)
uses only the included synthetic page.

```bash
OUT=/absolute/path/to/output
node scripts/film.mjs examples/promo.json --out "$OUT" --check
node scripts/film.mjs examples/promo.json --out "$OUT"
node scripts/edit.mjs examples/promo.json --out "$OUT" --storyboard
node scripts/edit.mjs examples/promo.json --out "$OUT"
```

1. **Write a shot list.** Pick the finished state first. Script a few short beats, each tied to what the viewer sees.
   Use stable Playwright selectors and assert visible results with `wait`. To discover controls, run
   `node scripts/film.mjs probe <url> --out "$OUT"`. It saves a screenshot and lists visible controls, including those
   in frames and open shadow roots, in `work/probe/`. Probe opens the URL in a fresh browser; add
   `--shot-list <path>` to open it as a take would (its `cdp`, `storageState`, `inject`, `locale`, `viewport` and
   `params`; a path then resolves against its `base`).
2. **Check.** `--check` runs the actions without keeping footage and reports what each selector matched. On failure,
   inspect `work/<id>/failed.png` and `failed.txt`; the control list prioritizes words from the failing selector.
3. **Film.** `work/<id>/takes/<time>/` keeps each take's `frames/` and `take.json` (actions, timing, element boxes, pointer,
   and diagnostics). The `latest` symlink points to the last successful take; failed takes have a `-failed` suffix.
   To edit an older take, repoint `work/<id>/latest` to `takes/<time>`.
4. **Storyboard.** Inspect `<id>.storyboard.png`: one frame per spoken cue and chapter, plus the final frame. Check that the focus
   matches the words, important controls stay visible, and the timing report has no flags. `--timing` prints just the
   report. Adjust narration, beat markers, or the requested duration instead of speeding the whole clip.
5. **Edit.** The full render refuses flagged timing. It writes `<id>.mp4` (burned-in captions), `<id>.clean.mp4` (no
   captions) and `<id>.srt`. Inspect the QA contact sheet in `work/<id>/<id>-qa/`, then play the MP4 to check audio,
   subtitle readability and sync. Report paths, duration and any browser errors or unverified checks. Do not publish
   without permission.

## Shot-list format

The JSON has `steps`, `narration` (a list of cues), and the following options. `id` defaults to the filename stem.
Relative file paths are relative to the shot list.

| Option | Meaning |
|---|---|
| `mode` | `promo` by default; use `tutorial` to show every click and focus on controls. |
| `base` | Base URL for `goto`, or a local example path such as `./index.html`. Without a base, use absolute URLs. |
| `params` | Query string added to page URLs on the base origin: `goto` and HTTP document navigations, not asset requests. Existing query parameters are kept. |
| `inject` | List of `{ "hosts": "<hostname regex>", "css": "file", "js": "file" }` entries; CSS and JS are individually optional. On matching documents, CSS is adopted as a stylesheet, not inserted as a node. JS runs before page scripts; use it only on pages you control and avoid adding nodes to a hydrating document. |
| `storageState` | Playwright storage state JSON for a signed-in test context. Keep it private. |
| `cdp` | Connect to a running Chromium browser by its CDP endpoint instead of launching one. Start it at 2× device scale (`--force-device-scale-factor=2`) for 2× footage. The take uses a fresh context with the existing default context's storage state unless `storageState` is supplied. |
| `frame` | Selector for one iframe. DOM steps target it; put `"top": true` on a step to target the top page. `goto` opens the top page. |
| `replay` | A Playwright request URL glob. Film with `--save-replay` to save matching request bodies and responses to `replays/<id>.json`. Later takes and checks match by request order, method, URL and body (JSON content or exact bytes for other bodies), without sending those requests. If the request changes or the saved replay lacks request bodies, record again with `--save-replay`. Saves include request and response bodies and response headers, which may contain private data. Delete the file or record a new replay to go live. |
| `replayIgnore` | Optional list of JSON keys to ignore when comparing replay request bodies, e.g. `["takeId"]`. These keys are ignored at every depth, including in objects inside arrays. Use only for values that change each take without changing the response. |
| `locale`, `viewport` | Default to `en-US` and `{"width": 1440, "height": 900}`. Supply even positive dimensions for the encoder. |
| `duration`, `initialSilence` | Set an exact clip duration in seconds, or omit it to follow the voice and picture. Opening silence defaults to 0.8 s. |
| `voiceSpeed`, `typingSpeed` | Kokoro synthesis speed (default 1.1) and edit-pass typing speed (default 4×). |
| `focus`, `pin` | Selectors whose boxes are logged for the edit. `focus` adds possible zoom targets; `pin` keeps visible elements in the camera crop. |
| `closeZoomed` | Allow a clip to end zoomed when the next shot or end card makes that intentional. |

**Film steps.** Use `{goto, wait?}`, `{click, wait?, keep?, cut?}`, `{press, wait?, keep?}`, `{type, text}`,
`{hover}`, `{scroll, block?}`, `{scrollInside}`, or `{wait, keep?}`. `wait` is a visible selector. `keep` keeps the
opening seconds of a wait before speeding it up (default 0.6). `cut` removes that many seconds after a click release;
reserve it for known visual glitches. Changing an action or the browser setup calls for a new take.
`{run: [command, ...args]}` runs a trusted executable from the shot-list folder (absolute paths also work), without a shell, in both takes and `--check`; it prints stdout and cuts its time from the video.

**Edit steps.** `{chapter: "Heading text"}` starts a chapter (see below). `{marker}` starts a beat; `{hold}` tells the edit where to spend spare time. Holds within the same beat
share time in proportion to their weights in seconds; without one, the last frame holds. `{zoom, area?, scale?, ms?}`
frames a selector or a CSS-pixel box `{x, y, width, height}`; `zoom: null` returns wide. `area` picks a normalized
subregion `[left, top, width, height]` of a selector's box. `{title, for?, place?}` overlays a short title (`place` can be
`left`); `{card, sub?, width?}` adds an end card, optionally covering just the left `width` CSS pixels of the take.
Add a selector to `focus` before filming if you may zoom to it later.

**Narration.** A cue is `{anchor?, text, say?, pauseAfter?}`. `anchor` names a marker; omit it for a continuation.
`text` is the caption; use `say` for a fuller phrasing or a pronunciation that Kokoro should actually speak. For example,
`"text": "Ready?", "say": "Are you ready to see the result?"`. `pauseAfter` adds silence in seconds; give the next cue
its own marker. Follow the [subtitle rules](subtitles.md): short natural clauses, at most two lines of 42 characters
and 20 characters per second. A single very short word or question may sound better expanded in `say`.

The voice sets the clock. Each beat gets its spoken length and the gap before the next anchored line (0.5 s, plus any
`pauseAfter`). The edit retimes the footage to fit, holding still frames as needed. Typing plays at 4× by default,
scrolling at 3×, pointer glides at 1.5×, ordinary waits at 8×, loads at most 0.4 s, and response waits about a second.
Clicks and results play at natural speed where possible. If the fixed duration cannot fit the voice and picture, the
report flags it; shorten the words or change the beat, not the overall playback speed.

## Camera and transitions

- Start and end wide. Ease the camera, use one zoom per place, and never zoom past 1.9×. Move straight to the next
  subject rather than going wide in between. Don't follow the pointer.
- Leave a visual beat after each action. Put a hold where viewers should read, and keep pinned controls in frame.
- Shorten waits instead of skipping the action. Mark screen changes with `transition` on the step that causes them.
  You can revise a transition after filming.

| When | Mark |
|---|---|
| Same topic, next screen one click away | `click`: show the click and a beat; play the load faster. |
| New topic | `cut`, at a sentence break, with the new title. |
| New site or distinct context | `fade`: 0.3-second cross-fade with a short title when it helps orient the viewer. |
| Several clicks whose path isn't the point | `cut` to the useful screen. |

The default is `fade` if the page host changed, `click` for a click that navigates on the same host, and `cut` for
another navigation on the same host.

## Tutorial mode

Set `"mode": "tutorial"` to show a path viewers can follow click by click. Try the
[bundled tutorial](../examples/tutorial.json) with the same check, film, storyboard and edit commands as the promo.

- The pointer stays visible and a ring marks each press. A navigating click always uses the `click` transition, even
  if marked `cut` or `fade` for a promo. Cuts may still remove dead time, but never the press.
- Loads, waits, typing, scrolling and glides use the usual faster playback. A corner badge shows the rounded speed
  on stretches longer than about 0.4 output seconds; it doesn't flash for short ramps.
- The camera starts and ends wide and eases toward the control each action uses, up to 1.9×. It stays at the same
  zoom when the next control already uses that crop, or pans to the next control without zooming out first. An explicit
  `zoom` takes over until `zoom: null` returns wide and re-enables automatic zooms.

In either mode, add `{chapter: "Heading text"}` at each new section. The heading appears as a title at the chapter
start and in the storyboard and timing report. The full edit writes `<id>.chapters.vtt` (WebVTT) and
`<id>.chapters.txt` (YouTube timestamps) next to the MP4. The first chapter starts at `0:00`.

Put one action on each line of the shot list. In the narration, name the control the viewer should use, in the same
words as its visible label. Use one chapter per doc heading so readers can jump to the matching section.

## Bring your own recording

Use [`build_demo.py`](../scripts/build_demo.py) when you have an existing recording. It takes an ffmpeg-readable video,
`narration.json` with a `segments` array, and `timeline.json` with measured marker times in the recording. See
[recording and timeline requirements](recording.md) and the [sample narration](../examples/narration.json).

```bash
python scripts/build_demo.py --raw "$OUT/raw.webm" --plan "$OUT/narration.json" \
  --timeline "$OUT/timeline.json" --output "$OUT/demo.mp4" \
  --work-dir "$OUT/build-cache" --also-mkv
```

`--voice` defaults to `af_heart` and `--speed` to 1.1. The builder caches spoken lines by text, voice and speed and
uses the same Kokoro pronunciations as decks. Use `say` for per-cue overrides. Unlike the shot-list editor, the builder
only pads the **final** frame, and markers are earliest starts; leave real screen time for each cue. An explicit
`--duration` can require bounded speed adjustments; the default automatic duration does not speed up the picture or
voice. Check that the build reports `Media validation passed.`, inspect the contact sheet and play the final file.

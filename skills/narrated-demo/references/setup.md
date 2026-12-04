# Setup

Commands assume a POSIX shell on macOS or Linux. Set `SKILL_DIR` to the directory containing `SKILL.md`.

## Media tools

Install ffmpeg/ffprobe with `libx264`, AAC and the `subtitles` filter (libass), and libsndfile for WAV output.

macOS with Homebrew:

```bash
brew install ffmpeg-full libsndfile
export PATH="$(brew --prefix ffmpeg-full)/bin:$PATH"
```

Ubuntu/Debian:

```bash
sudo apt-get update
sudo apt-get install ffmpeg libsndfile1 fonts-dejavu-core
```

Verify the capabilities; distribution packages differ:

```bash
ffmpeg -hide_banner -encoders 2>/dev/null | grep -E 'libx264|aac'
ffmpeg -hide_banner -filters 2>/dev/null | grep subtitles
ffprobe -version
```

Homebrew's regular `ffmpeg` may lack libass; `ffmpeg-full` is keg-only, so select its `bin` directory on PATH as
above. Install a subtitle font; the builder requests Arial and libass uses a system fallback if it is unavailable.

## Python and Kokoro

Use Python 3.10–3.12. Kokoro 0.9.4 does not support Python 3.13.

```bash
SKILL_DIR=/absolute/path/to/narrated-demo
python3 -m venv "$SKILL_DIR/.venv"
. "$SKILL_DIR/.venv/bin/activate"
python -m pip install -r "$SKILL_DIR/requirements.txt"
python -m spacy download en_core_web_sm
```

Kokoro downloads `hexgrad/Kokoro-82M` (about 330 MB, Apache-2.0) on first use and caches it in the Hugging Face
cache. It then synthesizes locally; no API key is required. The spaCy command preloads the English language data.
Try a cue before starting a long recording:

```bash
python "$SKILL_DIR/scripts/vo_timing.py" /tmp/narration-check "$SKILL_DIR/examples/narration.json" --lengths
```

The rig chooses `$PYTHON`, then `$SKILL_DIR/.venv/bin/python`, then `python3`. If you use an environment elsewhere,
set `PYTHON` to that interpreter. On macOS, prefer a short venv path if eSpeak reports that its `phontab` is missing.
Do not commit the environment, browser data or caches.

## Shot-list recording and editing

Install Node.js 20 or newer, then install the skill's Playwright dependency and its matching Chromium build:

```bash
cd "$SKILL_DIR"
npm install
npx playwright install chromium
```

On Linux, use `npx playwright install --with-deps chromium` to install Chromium's OS dependencies as well. The rig
runs Chromium headless. See [screen demos](screen-demo.md) to run the sample. For a user-supplied recording, the
Python builder does not need Node or Playwright.

## Slide decks

For slide frames, `deck.py` needs Chrome or Chromium on `PATH`, or set `CHROME` to its executable. On macOS with
Chrome in the standard location, for example:

```bash
export CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
```

The first deck with a Mermaid diagram downloads the pinned Mermaid script (about 3.5 MB, MIT) from jsDelivr into
`~/.cache/narrated-demo/` (or `$XDG_CACHE_HOME/narrated-demo/`) and checks its SHA-256. For an offline machine, copy
that cached `mermaid-<version>.min.js` from a machine that has it. Code highlighting uses Pygments.

Build the bundled example to check the setup:

```bash
mkdir -p /tmp/deck-check && cp "$SKILL_DIR/examples/deck.md" /tmp/deck-check/
python "$SKILL_DIR/scripts/deck.py" /tmp/deck-check/deck.md
```

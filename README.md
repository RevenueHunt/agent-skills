# RevenueHunt Agent Skills

Practical skills for coding agents. Plain Markdown instructions, small command-line helpers,
no required agent SDK, plugin, or MCP server.

## Narrated demos

[`narrated-demo`](skills/narrated-demo/SKILL.md) makes narrated slide decks, code explainers and short screen promos.
Pick the format that shows the idea best:

- **Slides or code:** turn Markdown into slides, diagrams, highlighted code, a playable deck manifest, or an MP4.
- **Screen promos:** film a reproducible browser shot list once. Edit the voice, camera, titles and timing without
  filming again. Get a storyboard, a subtitled MP4, a clean MP4 and SRT captions.
- **[Screen tutorials](skills/narrated-demo/examples/tutorial.json):** show every click, zoom in on controls, and add
  chapters viewers can jump to.
- **Existing recordings:** build from an ffmpeg-readable video and a narration plan with measured markers.

All formats use local Kokoro-82M narration, cached between builds. There is no hosted video service or TTS API key.

## Use with your agent

The skill follows the [Agent Skills format](https://agentskills.io/specification). Use it with
Claude Code, Codex, Pi, or another coding agent that can read files and run commands. Native skill
discovery varies by agent; the workflow does not depend on native discovery or any named tool API.

Install with the Skills CLI:

```bash
npx skills add RevenueHunt/agent-skills --skill narrated-demo
```

Or clone and symlink the skill:

```bash
git clone https://github.com/RevenueHunt/agent-skills.git
```

To maintain one source of truth, symlink the **entire** `skills/narrated-demo` directory from your
checkout into your agent's documented skill location. For example, with Pi:

```bash
mkdir -p ~/.pi/agent/skills
ln -s /absolute/path/to/agent-skills/skills/narrated-demo ~/.pi/agent/skills/narrated-demo
```

If an installation already exists, compare and preserve any local changes before replacing it;
do not overwrite it blindly. Edit the checkout and the symlinked installation updates immediately.
Copying the directory is also possible, but creates a separate snapshot you must synchronize.
Alternatively, keep the checkout anywhere and give your agent this prompt:

> Read `/absolute/path/to/agent-skills/skills/narrated-demo/SKILL.md` and follow it to make a
> narrated walkthrough of [local URL and journey]. Save the result to [output directory].
> Use disposable test data and do not publish the video.

## Setup and first demo

1. Follow [setup](skills/narrated-demo/references/setup.md). Use Python 3.10–3.12 and ffmpeg/ffprobe with libass.
   Shot-list screen demos also need Node.js 20+ and Playwright Chromium. Slides need a Chrome or Chromium executable.
2. Try the [synthetic promo](skills/narrated-demo/examples/README.md) or the
   [example deck](skills/narrated-demo/examples/deck.md). Neither needs accounts or customer data.
3. Inspect the storyboard or contact sheet and play the result with audio and captions before sharing it.

Setup targets macOS and Linux. Kokoro downloads model and language resources on first use, then synthesizes locally.
Your coding agent's own data handling still applies.

## Tests

From the repository root:

```bash
python3 -m unittest discover -s skills/narrated-demo/tests -v
node --test skills/narrated-demo/tests/*.test.mjs
```

The Python suite uses Markdown, Pygments, SoundFile, and NumPy. Media tests also require ffmpeg/ffprobe with
libx264, AAC, and libass subtitle support. They use generated audio rather than downloading a TTS model;
they validate the media pipeline, not voice quality. CI runs these tests and films and renders the promo on Linux.

## Safety and limitations

- Record isolated test state. Do not include credentials, browser profiles, customer information,
  or private URLs in public examples or artifacts.
- Recording, installing a skill, and publishing a video are separate permissions.
- For existing recordings, markers are earliest narration starts; they do not pause the picture between phases.
  Leave sufficient screen time and verify alignment after rendering.
- The skill documents a portable workflow; it does not claim end-to-end certification in every
  agent or browser integration.

## License and dependencies

Our skill instructions, helpers, and fixture are [MIT licensed](LICENSE).
[Kokoro code](https://github.com/hexgrad/kokoro) and
[model weights](https://huggingface.co/hexgrad/Kokoro-82M) are Apache-2.0 licensed and are downloaded
separately. ffmpeg, its codecs, Python dependencies, and browser tools retain their own licenses.
No model weights, browser binaries, or real application recordings are bundled.

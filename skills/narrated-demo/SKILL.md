---
name: narrated-demo
description: Make a narrated slide deck, a short screen-recorded promo, or a code explainer with local Kokoro voice and captions. Use for a demo video, product walkthrough, document summary, screencast, or technical explainer; choose the format before writing or filming.
license: MIT
compatibility: macOS or Linux; Python 3.10–3.12, Kokoro, and ffmpeg with libass. Slide decks need Chrome or Chromium; shot-list recording and editing need Node.js 20+ and Playwright Chromium. See references/setup.md.
---

# Narrated demo

Pick the format that best shows the idea. Use disposable data for recordings, write the words before polishing the
picture, and inspect the result with audio and captions before sharing. Recording is not permission to publish.

- **Slides for concepts, reports, and explainers:** let the slides carry key words and the voice carry sentences.
  Put one idea on each slide; use a small diagram when it shows a relationship better than a list. Follow
  [narrated slides](references/slides.md).
- **Screen recording for promos:** show one short path to a useful result. Leave a beat after actions, cut irrelevant
  navigation, and zoom only where the viewer needs help seeing. Film once and edit from the take. Follow
  [screen demos](references/screen-demo.md), including how to bring your own recording.
- **Screen recording for step-by-step instruction:** show the controls and the order a viewer needs to follow. See
  [tutorial mode](#tutorial-mode).
- **Code on slides:** show a small, highlighted excerpt or diff, not a whole file. Use a language-tagged block and
  highlight the lines the voice explains. See [code and step-by-step slides](references/slides.md#diagrams-code-and-step-by-step-slides).

[Setup](references/setup.md) covers the browser, ffmpeg, and the first Kokoro model download.

## Tutorial mode

Dedicated tutorial mode is not available yet.

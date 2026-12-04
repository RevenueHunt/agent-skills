"""Exercise rendering with generated media; no TTS packages or model download needed."""

from __future__ import annotations

import contextlib
import io
import json
import shutil
import sys
import tempfile
import unittest
import wave
from array import array
from pathlib import Path
from unittest.mock import patch

from test_build_demo import build_demo


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "ffmpeg/ffprobe required")
class MediaTests(unittest.TestCase):
    def test_build_renders_padded_video_subtitles_and_qa(self) -> None:
        with tempfile.TemporaryDirectory(prefix="narrated demo ") as directory:
            work = Path(directory)
            raw = work / "raw.mp4"
            audio = work / "speech.wav"
            plan = work / "plan.json"
            timeline = work / "timeline.json"
            output = work / "demo.mp4"
            build_demo.run([
                "ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
                "color=c=navy:s=320x200:r=30:d=1", "-c:v", "libx264", str(raw),
            ])
            build_demo.run([
                "ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
                "sine=frequency=440:duration=1", str(audio),
            ])
            plan.write_text(json.dumps({"segments": [
                {"anchor": "overview", "text": "Media fixture."},
                {"text": "Still in sync."},
            ]}))
            timeline.write_text(json.dumps({"markers": {"overview": 0.8}}))
            argv = [
                "build_demo.py", "--raw", str(raw), "--plan", str(plan),
                "--timeline", str(timeline), "--output", str(output), "--also-mkv",
                "--work-dir", str(work / "cache"),
            ]
            log = io.StringIO()
            with (
                patch.object(sys, "argv", argv),
                patch.object(build_demo, "prepare_raw_narration", return_value=([audio, audio], [1.0, 1.0])),
                contextlib.redirect_stdout(log),
            ):
                self.assertEqual(build_demo.main(), 0)

            self.assertIn("Media validation passed.", log.getvalue())
            self.assertGreater(build_demo.probe_duration(output), build_demo.probe_duration(raw))
            build_demo.validate_media(output, 3.3)
            build_demo.validate_media(output.with_suffix(".mkv"), 3.3, require_subtitles=True)
            subtitles = output.with_suffix(".srt").read_text()
            self.assertIn("00:00:00,800 --> 00:00:01,800\nMedia fixture.", subtitles)
            self.assertIn("00:00:01,800 --> 00:00:02,800\nStill in sync.", subtitles)
            self.assertGreater((work / "demo-qa" / "contact-sheet.jpg").stat().st_size, 0)
            self.assertTrue((work / "demo-qa" / "frame-final.jpg").is_file())
            pixel_format = build_demo.run([
                "ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                "stream=pix_fmt", "-of", "csv=p=0", str(output),
            ]).stdout.strip()
            self.assertEqual(pixel_format, "yuv420p")

    def test_reworded_narration_revoices_and_mixes_the_new_audio(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            raw = work / "raw.mp4"
            plan = work / "plan.json"
            cache = work / "cache"
            output = work / "demo.mp4"
            build_demo.run([
                "ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
                "color=c=navy:s=320x200:r=30:d=1", "-c:v", "libx264", str(raw),
            ])
            voices = {}

            def tone(path, frequency):
                build_demo.run([
                    "ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                    f"sine=frequency={frequency}:duration=1", str(path),
                ])

            def synthesize(missing, meta, said):
                self.assertEqual(meta, {"voice": "af_bella", "speed": 1.2})
                for path, text in missing.items():
                    path.parent.mkdir(parents=True, exist_ok=True)
                    tone(path, {"Original words.": 440, "Changed words.": 880}[text])
                    voices[text] = path
                    said[path].set_result(path)

            def render(say):
                plan.write_text(json.dumps({"segments": [{"text": "Same caption.", "say": say}]}))
                argv = ["build_demo.py", "--raw", str(raw), "--plan", str(plan), "--output", str(output),
                        "--work-dir", str(cache), "--voice", "af_bella", "--speed", "1.2"]
                with patch.object(sys, "argv", argv), contextlib.redirect_stdout(io.StringIO()):
                    self.assertEqual(build_demo.main(), 0)
                # Count zero crossings after the lead-in; this checks the actual mix, not cache filenames.
                with wave.open(str(cache / "narration.wav")) as mix:
                    mix.setpos(round(mix.getframerate() * 0.9))
                    pcm = array("h", mix.readframes(mix.getframerate() // 2))[::mix.getnchannels()]
                return sum(a < 0 <= b for a, b in zip(pcm, pcm[1:]))

            with patch.object(build_demo, "kokoro_voice", side_effect=synthesize) as synthetic_voice:
                self.assertAlmostEqual(render("Original words."), 220, delta=1)
                self.assertAlmostEqual(render("Changed words."), 440, delta=1)
                self.assertNotEqual(voices["Original words."], voices["Changed words."])
                # Overwrite the source at its existing cache path: no re-synthesis, but the mix must change.
                tone(voices["Changed words."], 660)
                self.assertAlmostEqual(render("Changed words."), 330, delta=1)
                self.assertEqual(synthetic_voice.call_count, 2)
            self.assertIn("Same caption.", output.with_suffix(".srt").read_text())

    def test_silent_audio_fails_validation(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            silent = Path(directory) / "silent.wav"
            build_demo.run([
                "ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
                "anullsrc=r=44100:cl=mono", "-t", "0.3", str(silent),
            ])
            with self.assertRaises(ValueError):
                build_demo.detect_volume(silent)


if __name__ == "__main__":
    unittest.main()

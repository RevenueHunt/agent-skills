"""Voice and measure the narration for the edit pass, using the media builder's cache and scheduler."""

import argparse
import json
import sys
from pathlib import Path

from build_demo import (
    PACING_GAPS,
    CommandError,
    DeckError,
    add_voice_arguments,
    choose_audio_speed,
    load_plan,
    load_timeline,
    prepare_raw_narration,
    resolve_anchors,
    schedule,
)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("work", type=Path)
    parser.add_argument("plan", type=Path)
    parser.add_argument("timeline", type=Path, nargs="?")
    parser.add_argument("picture", type=float, nargs="?")
    parser.add_argument("target", type=float, nargs="?")
    parser.add_argument("initial", type=float, nargs="?")
    parser.add_argument("--lengths", action="store_true", help="Only output the cue lengths in seconds")
    add_voice_arguments(parser)
    args = parser.parse_args()
    if not args.lengths and None in (args.timeline, args.picture, args.target, args.initial):
        parser.error("supply timeline, picture seconds, target seconds and initial silence, or --lengths")

    segments = load_plan(args.plan)
    _, raw = prepare_raw_narration(segments, args.work, args.voice, args.speed)
    if args.lengths:
        print(json.dumps(raw))
        return

    markers = load_timeline(args.timeline)
    gap = PACING_GAPS["tight"]
    video_speed = max(1.0, args.picture / args.target)
    resolved = resolve_anchors(segments, markers, video_speed)
    result = {"videoSpeed": video_speed, "audioSpeed": 1.0, "error": None}
    try:
        result["audioSpeed"] = choose_audio_speed(resolved, raw, gap, args.initial, args.target, 1.15)
    except ValueError as error:
        result["error"] = str(error)
    durations = [d / result["audioSpeed"] for d in raw]
    starts, ends = schedule(resolved, durations, gap, args.initial)
    result["lines"] = [
        {"marker": s.get("marker"), "anchor": s["anchor"], "start": a, "end": b, "length": d}
        for s, a, b, d in zip(resolved, starts, ends, durations, strict=True)
    ]
    print(json.dumps(result))


if __name__ == "__main__":
    try:
        main()
    except (CommandError, DeckError, RuntimeError, ValueError) as error:
        sys.exit(f"error: {error}")

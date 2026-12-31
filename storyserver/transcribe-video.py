"""Write word timestamps for the rendered MP4 segments, in milliseconds."""

import json
import sys
from pathlib import Path

from faster_whisper import WhisperModel


def main(manifest_file, output_file):
    manifest = json.loads(Path(manifest_file).read_text(encoding="utf-8"))
    model = WhisperModel("small", device="cpu", compute_type="int8", cpu_threads=2)
    tracks = []
    for filename in manifest["files"]:
        segments, _ = model.transcribe(
            filename, language=manifest["language"], word_timestamps=True, vad_filter=True
        )
        tracks.append([
            {"text": word.word, "start": round(word.start * 1000), "end": round(word.end * 1000)}
            for segment in segments
            for word in (segment.words or [])
        ])
    Path(output_file).write_text(json.dumps(tracks, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main(*sys.argv[1:])

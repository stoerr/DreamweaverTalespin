"""Write word timestamps for rendered audio or video files, in milliseconds."""

import json
import subprocess
import sys
from pathlib import Path

import numpy as np
from faster_whisper import WhisperModel


def main(manifest_file, output_file):
    manifest = json.loads(Path(manifest_file).read_text(encoding="utf-8"))
    model = WhisperModel("small", device="cpu", compute_type="int8", cpu_threads=2)
    tracks = []
    for filename in manifest["files"]:
        # Decode with the same FFmpeg tools already required by the exporter.
        # Passing samples also avoids PyAV differences between installations.
        decoded = subprocess.run(
            ["ffmpeg", "-nostdin", "-loglevel", "error", "-i", filename,
             "-map", "0:a:0", "-ac", "1", "-ar", "16000", "-c:a", "pcm_f32le", "-f", "f32le", "pipe:1"],
            check=True,
            stdout=subprocess.PIPE,
        )
        audio = np.frombuffer(decoded.stdout, dtype="<f4")
        segments, _ = model.transcribe(
            audio, language=manifest["language"], word_timestamps=True, vad_filter=True
        )
        tracks.append([
            {"text": word.word, "start": round(word.start * 1000), "end": round(word.end * 1000)}
            for segment in segments
            for word in (segment.words or [])
        ])
    Path(output_file).write_text(json.dumps(tracks, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main(*sys.argv[1:])

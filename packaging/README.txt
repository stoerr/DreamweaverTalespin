DreamweaverTalespin story server
================================

Requirements
------------
- Node.js 22 or newer (no npm install needed). Check: node --version
- Install ffmpeg (with libmp3lame, libx264 and AAC encoders) for MP3/MP4 generation and image processing, and zip for archives and EPUBs. Both must be on PATH. The image model renders character sheet captions if ffmpeg cannot render them with drawtext and a default font.
- An OpenAI API key (OPENAI_API_KEY) to generate outlines, chapters and audio.
  Without it the server still starts, but any request that needs generation
  fails with "Missing OPENAI_API_KEY environment variable" (see the log).
  Already existing or imported content is not affected.

Setup
-----
1. Extract the zip. The extracted folder is the install directory; below it is
   called INSTALL_DIR (use its real path, e.g. ~/DreamweaverTalespin).
2. Choose a working directory for your data and config, and enter it:

       mkdir -p ~/DreamweaverTalespin-data && cd ~/DreamweaverTalespin-data

3. Copy the example configuration there and edit it:

       cp INSTALL_DIR/server.conf.example ./server.conf

   Fields to review in server.conf:
   - port        listen port (example file: 3100; default without file: 3001)
   - baseUrl     public URL of the server, used in feeds and links; must match
                 port, e.g. http://localhost:3100
   - adminToken  random secret for uploads, manual image generation, and
                 /logs. An empty value disables these actions.
                 Use HTTPS for remote access.
   - importToken optional read-only key for loading stories into the browser
                 app across origins.
   - chatModel, ttsModel, imageModel, voice, temperature: OpenAI settings; defaults are fine.
     Narration uses gpt-realtime-2.1-mini / marin by default and is encoded as variable-bitrate mono MP3 (LAME quality 4).
     Existing Speech API model names automatically use Realtime mini; unsupported legacy voices use marin.
     MP3s include ID3v2.3 title, album, artist (author, default Dreamweaver Talespin) and track tags.
     The book cover and matching chapter illustration are embedded as pictures when available.
     Players may show only one picture. Artwork updates preserve encoded narration without re-encoding.
     The original narration is embedded as USLT. When subtitleVenv is configured,
     SYLT adds timing based on the MP3 itself. Existing MP3s are updated on download.
   - imageQuality and imageSize control newly generated artwork. Defaults are low and 1280x720 (width x height).
   - storiesDir  where stories are stored (default ./stories).

4. Export your OpenAI key in the shell that starts the server:

       export OPENAI_API_KEY=sk-...

Run
---
Always run from the working directory (the one containing server.conf):

    INSTALL_DIR/bin/start.sh     # start in the background
    INSTALL_DIR/bin/stop.sh      # stop it

Check that it started: look at ./logs/dreamweaver.log for the line
"Story server listening on port ...", then open http://localhost:3100/ (story list)
(use your port). Open http://localhost:3100/weaver/ for the included browser
app. The app uses its own browser-local OpenAI API key; use HTTPS or localhost
for clipboard access and offline support. The PID is in ./logs/dreamweaver.pid.
To run in the foreground instead: node INSTALL_DIR/storyserver/server.js

Importing a story
-----------------
In the browser app, use Transfer to Server, enter the adminToken and story ID,
and upload. When opened at /weaver/, the server URL is prefilled.
Alternatively:
    INSTALL_DIR/bin/uploadstory.sh <file|-> [slug]

- <file> is a JSON file created by the browser app's "Export Story Data"
  button (it must contain "version": 1); "-" reads it from stdin.
- slug is the story name in the URL. It defaults to the file name without
  extension; it is required when reading from stdin.
- Needs curl and a server.conf in the current directory with a port (or
  url/baseUrl) and the adminToken configured on the server.
- Fails with a non-zero exit code if the server rejects the import
  (e.g. 400 Unsupported version, 401 Unauthorized, 409 story exists).

Audiobook video export
----------------------
On a story page, open Story tools and choose Play video (MP4).
Prepare all chapter illustrations first; missing chapter audio is synthesized as needed.
The new tab waits for the server to render a 1280x720 H.264/AAC MP4. The video opens with the book cover, title and subtitle, with spoken title, subtitle and short description; missing cover art is generated as needed. The server always uses OpenAI image editing to add the title and subtitle to a separate cached cover image (the original cover is not modified). Older cached title cards and MP4s are regenerated lazily with the new rendering version. Each chapter starts with a two-second silent pause on its image. Intro narration and existing chapter audio are reused when possible.
When rendering finishes, the browser plays the MP4; use the browser's save or download controls if needed. If the request times out, retry the same link; the render continues. One current MP4 is cached per story.
The MP4 includes navigation chapters. The YouTube chapters link downloads timestamps
to paste into the video description. FFmpeg and ffprobe must be on PATH.
To enable a selectable subtitle track and SRT download, run these commands
from the installation directory under the account that runs the server:

    uv venv --managed-python --python 3.12 .venv
    uv pip install --python .venv/bin/python 'faster-whisper>=1.2,<2'

Set subtitleVenv=.venv in server.conf and restart the server. The path is
relative to the installation directory. On the first subtitled render,
the service downloads Whisper Small into its model cache. It
uses local speech recognition for timing. Captions keep the narration script (or
saved chapter text for older recordings), with estimated times between recognized
matches. Upload the SRT separately in YouTube Studio.

Audio introduction and archives
-------------------------------
The video introduction (title, subtitle and short description) is also available as
/stories/<slug>/audio/000.mp3, with track number 0 and book-cover artwork. It reuses
the video narration cache. The playlist, RSS and Download all audio ZIP include
000.mp3 before chapters 001.mp3, 002.mp3, and so on. Both the HTTP and ZIP M3U
playlists use relative filenames in the same directory. New ZIPs include the
available book cover as cover.jpg at the archive root. Existing ZIPs and MP3s
are served as stored.

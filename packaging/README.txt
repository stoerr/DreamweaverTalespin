DreamweaverTalespin story server
================================

Requirements
------------
- Node.js 22 or newer (no npm install needed). Check: node --version
- Install ffmpeg for MP3 generation and image processing, and zip for archives and EPUBs. Both must be on PATH. The image model renders character sheet captions if ffmpeg cannot render them with drawtext and a default font.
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
   - importToken secret that uploadstory.sh sends. If set (the example uses
                 "change-me"), the import is rejected with 401 unless the
                 token matches, so change it to your own secret. If empty,
                 no token is checked.
   - chatModel, ttsModel, imageModel, voice, temperature: OpenAI settings; defaults are fine.
   - imageQuality and imageSize control newly generated artwork. Defaults are low and 1008x672 (width x height).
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
In the browser app, use Transfer to Server, enter the importToken and story ID,
and upload. When opened at /weaver/, the server URL is prefilled.
Alternatively:
    INSTALL_DIR/bin/uploadstory.sh <file|-> [slug]

- <file> is a JSON file created by the browser app's "Export Story Data"
  button (it must contain "version": 1); "-" reads it from stdin.
- slug is the story name in the URL. It defaults to the file name without
  extension; it is required when reading from stdin.
- Needs curl and a server.conf in the current directory with a port (or
  url/baseUrl) and an importToken. The importToken must be non-empty for the
  script, and must equal the one the server runs with.
- Fails with a non-zero exit code if the server rejects the import
  (e.g. 400 Unsupported version, 401 Unauthorized, 409 story exists).

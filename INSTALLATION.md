# Installation

DreamweaverTalespin has two parts: a browser app in `docs/`, and a story server in `storyserver/`. This guide covers the story server. There are two ways to get it:

- **A. Build it yourself** from a checkout of the repository.
- **B. Download the packaged zip** from GitHub Packages.

Both end with the same run steps (see [Run the server](#run-the-server)).

## Requirements

- **Node.js 22 or newer** to run the server. No `npm install` is needed. Check with `node --version`.
- Install **FFmpeg** (including `ffprobe`) for MP3/MP4 generation and image processing, and **zip** for archives and EPUBs. These tools must be on the server's PATH. The server renders exact character sheet captions when FFmpeg supports `drawtext` with a default font. Otherwise the image model renders the caption, so spelling may vary. On macOS use `brew install ffmpeg` and the system `zip`.
- **OpenAI API key** to generate outlines, chapters and audio. Without it the server still starts; requests that need generation fail with `Missing OPENAI_API_KEY environment variable` (see the log).
- For option A only: **Git**, **Java 17** and **Maven 3** (tested with 3.9).
- For option B only: **curl** and a GitHub token with the `read:packages` scope.

## A. Build from source

1. Check out the repository:

   ```sh
   git clone https://github.com/stoerr/DreamweaverTalespin.git
   cd DreamweaverTalespin
   ```

2. Build the zip:

   ```sh
   mvn -B package
   ```

   This creates `target/DreamweaverTalespin-<version>.zip`. The `-SNAPSHOT` builds from `develop` produce a zip with a `-SNAPSHOT` suffix; a release build (e.g. `1.0.0`) has no suffix.

3. Unpack the zip to the install directory of your choice:

   ```sh
   mkdir -p ~/DreamweaverTalespin
   unzip target/DreamweaverTalespin-<version>.zip -d ~/DreamweaverTalespin
   ```

   The zip has no wrapping folder, so the files land directly in `~/DreamweaverTalespin`.

Continue with [Set up the working directory](#set-up-the-working-directory).

## B. Download the packaged zip

Packages are published to GitHub Packages with each release. The release page is at <https://github.com/stoerr/DreamweaverTalespin/releases>.

1. Create a GitHub personal access token with the `read:packages` scope and put it in an environment variable (replace `<your-user>`):

   ```sh
   export GITHUB_USER=<your-user>
   export GITHUB_TOKEN=ghp_...
   ```

2. Download the zip (example: version 1.0.0):

   ```sh
   curl -fL -H "Authorization: Bearer $GITHUB_TOKEN" -o DreamweaverTalespin-1.0.0.zip \
     https://maven.pkg.github.com/stoerr/DreamweaverTalespin/net/stoerr/dreamweavertalespin/dreamweavertalespin/1.0.0/dreamweavertalespin-1.0.0.zip
   ```


3. Unpack it:

   ```sh
   mkdir -p ~/DreamweaverTalespin
   unzip DreamweaverTalespin-1.0.0.zip -d ~/DreamweaverTalespin
   ```

Continue with [Set up the working directory](#set-up-the-working-directory).

## Set up the working directory

The install directory (`~/DreamweaverTalespin` above) contains the program only. Your stories and configuration go in a separate working directory.

1. Create it and enter it:

   ```sh
   mkdir -p ~/DreamweaverTalespin-data && cd ~/DreamweaverTalespin-data
   ```

2. Copy the example configuration and edit it:

   ```sh
   cp ~/DreamweaverTalespin/server.conf.example ./server.conf
   ```

   Review these fields in `server.conf`:
   - `port`: listen port (example: `3100`).
   - `baseUrl`: public URL of the server, used in feeds and links. Must match the port, e.g. `http://localhost:3100`.
   - `adminToken` enables story uploads, manual image generation, and the direct-access `/logs` viewer. Generate a random token (for example with `openssl rand -hex 32`) and use HTTPS for remote access. The browser remembers the verified token in local storage and shares it between admin tools on the same origin. A SPA hosted on a different origin remembers the token separately. An empty token disables admin actions.
   - `importToken` is an optional, separate read-only key for **Load from Server**. Configuring it enables cross-origin loading. With an empty key, the SPA hosted on the story server can load stories directly.
   - `storiesDir`: where stories are stored (default `./stories`, relative to this directory).
   - `chatModel`, `ttsModel`, `imageModel`, `voice`: OpenAI models and voice used for generation. The example sets `chatModel=gpt-6.2-sol` and `imageModel=gpt-image-2.5-flare`. Use models your API key has access to.
   - `imageQuality` and `imageSize` control newly generated cover images, chapter illustrations, and character sheets. The defaults are `low` and `1008x672` (width × height in pixels). You can override both settings in an individual story's `config.json`.

3. Export your OpenAI key in the shell you start the server from:

   ```sh
   export OPENAI_API_KEY=sk-...
   ```

## Run the server

Always run the scripts from the working directory (the one containing `server.conf`):

```sh
~/DreamweaverTalespin/bin/start.sh   # start in the background
~/DreamweaverTalespin/bin/stop.sh    # stop it
```

Check that it is running:

- `logs/dreamweaver.log` should contain `Story server listening on port 3100`.
- Open <http://localhost:3100/> in a browser (use your port). It redirects (HTTP 302) to the story list at `/storyindex.html`.
- Open <http://localhost:3100/weaver/> for the Dreamweaver browser app. `/weaver` redirects to `/weaver/`. The packaged distribution includes the app; no separate web server is required. The app still uses your browser's OpenAI API key, stored per origin in localStorage. Use HTTPS (or localhost) for browser features such as clipboard access and the offline service worker.
- The process ID is in `logs/dreamweaver.pid`.

To run in the foreground instead (stop with Ctrl+C):

```sh
node ~/DreamweaverTalespin/storyserver/server.js
```

## Import a story

Use **Transfer to Server** in the browser app and enter the server's `adminToken` and the story ID. When opened at `/weaver/`, the URL defaults to the current server.

Alternatively, stories exported from the browser app ("Export Story Data") can be imported with:

```sh
~/DreamweaverTalespin/bin/uploadstory.sh <file.json|-> [slug]
```

- `<file.json>` must contain `"version": 1`. `-` reads from standard input.
- `slug` is the story name in the URL. It defaults to the file name without extension and is required when reading from stdin.
- Needs `curl` and a `server.conf` in the current directory with a port or server URL and the matching `adminToken`.

## Troubleshooting

- **`start.sh` says it started, but the port does not answer.** Read `logs/dreamweaver.log`. A missing Node.js or a port already in use shows up there.
- **`Missing OPENAI_API_KEY environment variable`** in the log: export `OPENAI_API_KEY` in the shell before `start.sh`, then restart with `stop.sh` and `start.sh`.
- **Upload returns 401** when the supplied admin token is missing or incorrect. **Upload returns 403** when the server has no admin token configured. Restart the server after changing `server.conf`.
- **Port already in use:** change `port` and `baseUrl` in `server.conf`.

## Media downloads

Set `baseUrl` to the address reachable by your player. The fallback is http://localhost:<port>.
The HTTP playlist at `/stories/<slug>/audio/<slug>.m3u` uses relative filenames: `000.mp3`
(the video introduction), followed by `001.mp3`, `002.mp3`, and so on. They refer to files
in the same audio directory as the playlist. The ZIP includes the same relative playlist
and all MP3s. The RSS feed uses full URLs built from `baseUrl`.

MP3s contain ID3v2.3 title, album, artist and track tags. Available book covers and chapter
illustrations are embedded directly as front-cover and illustration pictures; players may display
only one picture. Cached MP3 artwork is refreshed without regenerating or re-encoding narration.
Missing illustrations are not generated solely for tagging. Track 000 reuses the cached video intro
and embeds the book cover. Old audio ZIPs are rebuilt automatically to include the intro and updated tags.
The old chapters/*.mp3 URLs are retired.

MP3s also store the original narration in the ID3v2.3 USLT tag. Older recordings without a saved
script use the available chapter text. With `subtitleVenv` configured, SYLT adds timestamps based on
each MP3's audio, including the intro. A compatible player can show the transcript in its lyrics view.
Existing MP3s and ZIPs update on download without re-encoding the narration. The initial timing pass
can delay the first download.

Existing chapter Markdown is normalized on read. Cached narration is reused. MP3 tags and ZIPs
refresh when their sources change. Cached EPUBs are reused.
To regenerate an affected download, move it and dependent archives aside while the server is stopped.
Recreating an MP3 incurs speech generation charges. Restart the server after installing the new distribution.

## YouTube video export

Open **Story tools** on a story page. **Play video (MP4)** opens a video with chapter markers for
the introduction and each chapter. **YouTube chapters** downloads `<slug>-kapitel.txt` for the
video description. It combines short sections to meet YouTube's ten-second minimum and adds a
note when there are fewer than three eligible chapters. All export links share the same render.

To enable selectable subtitles in the MP4 and the **Download subtitles (SRT)** link, install
[faster-whisper](https://github.com/SYSTRAN/faster-whisper) on the story server. Run these commands
in the application installation directory under the account that runs the server.

```sh
uv venv --managed-python --python 3.12 .venv
uv pip install --python .venv/bin/python 'faster-whisper>=1.2,<2'
```

Set `subtitleVenv=.venv` in the server's `server.conf` and restart the story server. The path is relative
to the application installation directory, which contains `storyserver/` and `bin/`. The server runs
`.venv/bin/python` from that installation even when `server.conf` is in a separate working directory.
The first subtitled export downloads the multilingual
Whisper Small model into the service user's cache. The subtitle text comes from the original narration
script, or the saved chapter text for older recordings. Speech recognition runs locally on the CPU and
provides timing anchors. Unmatched words keep their original wording and get estimated times. A chapter
with no saved text has no captions. Upload the SRT separately in YouTube Studio.

Run all offline regression tests from a source checkout with `npm test` (no `npm install` needed).
They do not start a server or call OpenAI. MP3 integration tests use local FFmpeg/ffprobe
and are skipped if those tools are unavailable; GitHub Actions ensures they are installed. GitHub Actions runs the same suite on pull requests
targeting `develop` and on pushes to `develop`, using Node.js 22.

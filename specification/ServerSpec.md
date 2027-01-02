Story FS Server Specification

This specification complements the [Algorithm](Algorithm.md) and defines a HTTP server that creates stories
in the specified way from a basic story configuration describing the story idea.
The server maps requests to lazily generated filesystem
resources so that the story parts are generated on demand.

The server code is in directory [storyserver](../storyserver), done with Node.js 22+ with FFmpeg for MP3 tags and zip for archives and will be run on a small Linux box. For testing it can be run within a test setup in
[testserver/](../testserver). Files there:

- server.js is the actual HTTP server.
- mapper.js implements the lazy generation logic per this specification, defining the mapping of paths to files and
  calling the appropriate generation functions from storygen.js.
- storygen.js implements the actual story generation logic per Algorithm.md.
- openai.js implements the OpenAI API calls.

The OpenAI API key is provided via the environment variable OPENAI_API_KEY. There is a server.conf in the directory
the server is started in that defines port and the OpenAI models to use.

⸻

1. Filesystem layout

Base directory: stories/.

Each story: stories/{slug}/

Required files and directories:
• stories/{slug}/config.json
• Input configuration for the story.
• Contains at least:
• title (string)
• language (code, e.g. "en")
• storyIdea (string)
•    (Optional) model / temperature settings for text generation
•    (Optional) ttsModel / voice / ttsInstructions settings for audio generation
•    (Required) port (listening port) and optional baseUrl (used to build absolute URLs in RSS)
• Stored content and lazily created media caches:
• stories/{slug}/outline.json
• stories/{slug}/chapters/NNN.md (chapter N, zero-padded)
• stories/{slug}/chapters/NNN.jpg (illustration for chapter N, landscape by default)
• stories/{slug}/audio/NNN.mp3 (000 is the introduction; chapters start at 001)
• stories/{slug}/audio/.NNN-artwork.json (artwork, tag, narration and MP3 version cache)
• stories/{slug}/audio/.zip-sources.json (audio versions included in the ZIP cache)
• stories/{slug}/audio/{slug}.m3u (playlist with relative links to all mp3 files)
• stories/{slug}/audio/{slug}.zip (zip with all mp3s, generated via external zip)
• stories/{slug}/{slug}.mp4 (on-demand audiobook video; cache rebuilt when source media changes)
• stories/{slug}/.video-sources.json (internal version signature for the MP4 cache)
• stories/{slug}/.video-intro.pcm and .video-intro.json (internal reusable narration and its cache signature)
• stories/{slug}/.video-title-card.jpg and .video-title-card.json (cached title card with text and its source signature)
• RSS is generated dynamically
• stories/{slug}/cover.jpg (generated cover art from story idea)
• stories/{slug}/characters/landscape/characterNNNName.jpg (one JPEG per outline character, with the character name rendered into the image)

{slug} is a short, URL-safe identifier, derived from the title when the story is created and kept stable.

⸻

2. HTTP API

Story-specific endpoints are under /stories/{slug}/….

2.0 Dreamweaver SPA
• GET or HEAD /weaver redirects to /weaver/.
• GET or HEAD /weaver/ serves the browser app from the installation's docs/ directory; the public assets (JavaScript, CSS, icons, prompts, schema, service worker) are served below the same prefix.
• Unknown assets return 404; methods other than GET and HEAD return 405. No server configuration or story files are served by this route.
• The browser app remains client-side. It uses its own OpenAI key in browser localStorage and can upload and load stories via the story server. The original / and /storyindex.html routes remain the story index.
• Server-generated HTML uses a nonce-based Content Security Policy to prevent injected scripts in chapter Markdown from accessing SPA storage on the same origin.

2.0 Import story (server-side creation)
• POST /stories/{slug} with JSON body (version 1 export)
    • Creates stories/{slug}/config.json from the provided export payload. Creates outline.json when the export includes outline entries, and writes any provided chapter texts to chapters/NNN.md. An empty outline imports as a draft.
    • 201 Created on success.
    • Configure adminToken in server.conf and send it in the X-Story-Admin-Token header. The upload endpoint supports cross-origin POST and OPTIONS when the token is configured. Use HTTPS for remote browser access.
    • Exports using Browser Voice use the server's speech model and voice for downloadable audio. Realtime exports preserve their selected Realtime model and voice.
    • 400 Bad Request on invalid JSON/unsupported version.
    • 409 Conflict if story already exists.

2.0 Export story to the SPA
• GET /stories/{slug}/export.json returns the version 1 SPA export with the export timestamp, saved settings, outline, character descriptions, and available chapter texts. The Story tools menu offers the same JSON as a download. A story with only a config can be loaded as a draft. The endpoint does not generate an outline or chapter text.
• Both applications accept the same storyState fields. The optional settings object contains application-specific key-value pairs. Each importer applies the settings it recognizes and ignores keys it does not support.
• The export includes storyDetails and each character's characterDetails when available. The short story description, character cards, and chapter summaries show additional details in Bootstrap tooltips.
• The seven book concept fields travel with the storyState in version 1 JSON exports. The story page displays them in a collapsed Book concept section with a separate disclosure for each field.
• The short story description also offers an expandable view with the full storyDetails text.
• If importToken is configured, send it in the X-Story-Import-Token header. Same-origin downloads also accept X-Story-Admin-Token. Cross-origin loading remains available with the secondary read key.
• 401 Unauthorized if a configured key is missing or incorrect. 404 Not Found if the story does not exist.

2.0 Global story index
• GET /storyindex.html (or /storyindex)
    • 200 OK + text/html: lists all stories discovered under stories/{slug}/ that contain a config.json, showing title, subtitle when available, and whether the outline exists. Links into each /stories/{slug}/index.html. Shows existing cover thumbnails without initiating generation for stories that lack covers.

2.0 Server log viewer
• GET or HEAD /logs redirects to /logs/ when enabled. The viewer has no links from other pages.
• `adminToken` in `server.conf` enables the viewer. The browser uses its saved admin token or asks for it on first use. GET /logs/text requires X-Story-Admin-Token or HTTP Basic credentials with the username `logs`. Use HTTPS for remote access.
• A successful GET /logs/text returns up to 250 recent lines from `logs/dreamweaver.log`, reading at most 128 KiB. An empty server token returns 404. Missing or invalid credentials for the log text return 401. Responses are marked for no caching and no indexing.

2.0 Story landing page
• GET /stories/{slug}/ (or /stories/{slug}/index.html)
    • 200 OK + text/html: Generated summary page rendered with Bootstrap (via CDN) in a light pastel style.
    • Shows config.json data, outline (if present), character list, and links to outline.json, feed.rss, and every chapter’s Markdown/HTML/audio paths (even if not yet generated).
    • Includes a “Generate outline” button that calls /stories/{slug}/outline.json; reloads the page when the outline is ready.
    • If the outline exists, starts any missing artwork in the background. The page shows each character sheet and the cover as they become available. Click a sheet to enlarge it to fit the window, and click again or press Escape to close it.

2.1 Outline
• GET /stories/{slug}/outline.json

Responses:
• 200 OK + JSON body: outline.json content.
•	404 Not Found if {slug} or config.json is missing.

2.2 Chapter text (Markdown)
• GET /stories/{slug}/chapters/{n}.md

{n} is 1-based, non-padded; server maps to chapters/NNN.md.

Responses:
• 200 OK with `Content-Type: text/markdown; charset=utf-8` and the content of chapters/NNN.md.
•	404 Not Found if {slug} or requested chapter index is outside the outline.

2.3 Chapter audio
• GET or HEAD /stories/{slug}/audio/{n}.mp3

Responses:
• GET streams audio/NNN.mp3. Track 000 is the same title/subtitle/short-description narration used by the video introduction, reusing its cached PCM; tracks 001 onward are chapters. A single byte range returns 206, an unsatisfiable range returns 416.
• MP3s use ID3v2.3 with title, album (book title), artist (author, default Dreamweaver Talespin), and track number. Available book covers are embedded as APIC front-cover pictures and corresponding chapter images as APIC illustrations. Track 000 embeds the book cover and has track number 0. Players may display only one of the embedded pictures. Missing illustrations are not generated just for tagging.
• Track 000 and each chapter store available original narration in an ID3v2.3 USLT frame. With subtitleVenv configured, faster-whisper provides timing anchors from each MP3, and the same original words are stored as a timed SYLT transcription. The timestamps start at the beginning of that MP3. Tracks without a saved narration script use the available chapter text.
• Artwork or transcript changes update cached MP3s by copying the encoded audio stream, without new narration or audio re-encoding. Timing for an existing recording is reused when only artwork changes.
• HEAD returns headers only. Length is available once the MP3 exists; HEAD never synthesizes speech or updates tags.
•	404 Not Found if {slug} or chapter index invalid.

2.4 RSS feed
• GET /stories/{slug}/feed.rss

Responses:
• 200 OK + application/rss+xml body.
•	404 Not Found if {slug} or config.json missing.

2.5 Chapter HTML view
• GET /stories/{slug}/chapters/{n}.html

Responses:
• 200 OK + text/html body: page that fetches and renders the Markdown via a CDN markdown renderer (e.g., marked), styled with Bootstrap.
• Page shows navigation links to previous/next chapter when known (from outline.json) and back to /stories/{slug}/index.html.
• The chapter illustration appears above the text as soon as it is ready. The story page shows thumbnails beside the chapter summaries.

2.6 Audio playlist
• GET /stories/{slug}/audio/{slug}.m3u

Responses:
• 200 OK + audio/x-mpegurl: M3U playlist with relative filenames in the same audio directory, starting with 000.mp3 (Introduction), followed by 001.mp3, 002.mp3, etc. The HTTP and ZIP playlists have identical entries and do not depend on baseUrl. Includes #EXTM3U and #EXTINF lines with chapter titles when available.
• 404 Not Found if {slug} or config.json missing.

2.7 Audio archive
• GET /stories/{slug}/audio/{slug}.zip

Responses:
• 200 OK + application/zip: zip containing a relative playlist, 000.mp3 (Introduction) first, and all chapter MP3 files (001.mp3, 002.mp3, …). Legacy ZIPs are rebuilt to include the intro. Source signatures refresh archives when narration, tags, or artwork updates change the included MP3s; internal cache manifests are excluded.
• 404 Not Found if {slug} or config.json missing.

2.8 Cover image
• GET or HEAD /stories/{slug}/cover.jpg

Responses:
• Existing PNG files from earlier installations are served as image/png and embedded as PNG in new EPUBs. They are never regenerated automatically.
• 200 OK + image/jpeg: generated cover art based on the story idea (model set by imageModel, default gpt-image-2.5-flare).
• 202 Accepted while cover generation is running, with Retry-After. A GET for a missing cover starts generation if the outline exists. A HEAD request only checks availability.
• 404 Not Found if the story or outline is missing, or a HEAD request finds neither a cover nor an active job.

• The story page can request a new cover via POST /stories/{slug}/cover-generation with the X-Story-Action header set to regenerate-cover. The server returns 202 and the current cover version, then generates the replacement in the background using the character sheets already on disk. A successful job atomically replaces the cover.
• The cover button opens a dialog for the admin token and an optional prompt. The request accepts an optional JSON `changes` string of up to 2,000 characters, which is added to the cover prompt.
• GET /stories/{slug}/cover-generation returns 202 while cover generation is running and 200 with the available cover version (or null) when idle. The page swaps in the new image once it has loaded.

2.9 Character sheets
• GET or HEAD /stories/{slug}/characters/characterNNNName.jpg
• The filename uses ASCII letters and digits, with a 1-based outline number and the character name. 200 when the sheet exists, 202 while artwork generation is running, or 404 when no sheet or active artwork job exists. Numeric URLs still serve saved portrait sheets.
• New sheets use the configured image size and carry a caption with the name from the outline. When a legacy portrait sheet is available, the server uses it as a visual reference for the new sheet.
• Each character has a regeneration button. POST /stories/{slug}/characters/{filename}/generation with X-Story-Action set to regenerate-character-sheet starts or joins a background job and returns 202 plus the current sheet version. GET on the same route returns 202 while work is pending and 200 with the available version (or null) when idle. The old image stays visible until a replacement has loaded.
• The regeneration button opens a dialog for the admin token and an optional prompt. The request accepts a JSON `changes` string of up to 2,000 characters. The current sheet is used as the image reference. If a sheet job is already running, a request with changes returns 409 and the page keeps the unsent text for a retry.
• For a new cover, the server first generates the missing sheets and then gives all of them to the image model as visual references alongside the cover prompt. For more than 16 characters, FFmpeg groups the sheets into reference grids for the image API. If a sheet fails, a later story-page request can retry it while reusing the completed sheets.

2.10 Chapter illustrations
• GET or HEAD /stories/{slug}/chapters/{n}.jpg
• Returns 200 with image/jpeg when an illustration exists, 202 when the first illustration is pending, or 404 for an unknown chapter or unavailable image. Both methods only read artwork or its status.
• Chapter image generation starts on request. Once the character sheets are ready, POST /stories/{slug}/chapter-image-generation with X-Story-Action set to generate-chapter-images starts a background batch. It uses each chapter's outline, an excerpt of any available chapter text, and the same character sheet references across the batch. Existing images remain visible until their JPEG replacements are ready.
• Each chapter has its own generation button in the story overview and chapter reader. POST /stories/{slug}/chapter-image-generation/{n} with X-Story-Action set to regenerate-chapter-image queues just that chapter and accepts an optional JSON `changes` prompt. It shares the batch's background queue and character references.
• GET /stories/{slug}/chapter-image-generation returns the pending chapter numbers and the available image versions for the story.
• In the story overview and chapter reader, click an illustration to enlarge it to fit the browser window while preserving its aspect ratio. Click again or press Escape to close it.

2.11 Audiobook video (YouTube upload)
• The story page's Story tools include a Play video (MP4) link next to Download all audio. It opens the browser's native video player in a new tab, with playback, seeking and optional saving via browser controls; no separate generation button, admin authorization or progress polling is needed.
• GET /stories/{slug}/{slug}.mp4 lazily generates and streams the completed video (Content-Type video/mp4, inline filename, byte ranges). If current media is cached, it is served immediately. Concurrent requests for the same story share generation; render jobs for different stories run sequentially. The client waits for complete generation before playback, like the audio archive. Generation continues if the client disconnects or the 15-minute HTTP deadline expires; retry the same URL.
• A chapter illustration must exist for every chapter before starting; otherwise return 409 with the missing chapter numbers. Missing chapter illustrations are not automatically generated by the video job. Missing narration is generated in story order using the existing audio pipeline. Existing MP3s are reused. Progress is written to the server log.
• The video opens with the book cover, overlaid with the title and subtitle; if the cover is missing it is generated lazily. The title, subtitle and short book description are read using the story's Realtime narration settings. Opening narration is cached by text and speech settings independently of chapter artwork. The existing cover is always edited with the configured OpenAI image model to add title and subtitle; FFmpeg does not render cover text. The separate 1280x720 title card is cached by cover version, title/subtitle and image settings, with a renderer version that invalidates older title cards; the original cover is unchanged. Opening the individual story page schedules missing or stale title-card generation in the background, sharing the job with video generation. The page itself keeps displaying the original cover. The story list requests the current cached title card via GET /stories/{slug}/list-cover.jpg, falling back to the saved original cover; this endpoint never initiates generation. Title cards and MP4s cached under the previous rendering version are regenerated lazily. Generated typography may contain errors and can be inspected in the video. Every chapter starts with its illustration and two seconds of silence before its narration, including the first chapter. Existing chapter narration is reused; artwork tags may be refreshed without re-encoding its audio.
• The video shows each chapter image for its corresponding narration, in outline order. Older/non-16:9 images are fitted with black bars, never cropped or distorted. FFmpeg renders 1280x720 H.264 (24 fps, CRF 21, still-image tuning, 10-second max GOP, YUV420p) and 80 kbit/s AAC mono at 48 kHz. Per-chapter segments are concatenated without re-encoding. MP4 fast-start makes the final file suitable for upload and progressive download.
• HEAD never generates audio or video; it returns the MP4 headers and content length only when the cache is current. For an eligible story whose render is not current, return 200 without a content length. Unknown stories return 404; missing chapter illustrations return 409.
• The MP4 embeds navigation chapters at the rendered segment boundaries. GET /stories/{slug}/{slug}-kapitel.txt downloads timestamps and titles for the YouTube description. Short sections are combined in the text export, which notes when it contains fewer than three eligible chapters.
• With subtitleVenv=.venv configured in server.conf, the render uses faster-whisper word timestamps from the rendered audio, including chapter pauses. The environment is resolved relative to the application installation and the server launches its bin/python directly. The subtitle wording comes from the saved narration script, or the chapter text for older recordings. Recognition supplies timing anchors, with estimated times between matches. A chapter with no source text has no captions. The selectable MP4 text track and /stories/{slug}/{slug}.srt are built from the same captions. The SRT endpoint returns 404 when subtitles are disabled. The MP4 and companion files share a render and cache, and HEAD does not start generation for any of the files.
• The cache is valid only for the current outline, cover and chapter image/audio file versions, opening narration text/settings, and encoder format version. A fresh render publishes one replacement MP4 atomically and cleans temporary files on success or failure. A source change during rendering fails the job rather than making an outdated video available. Video FFmpeg commands have a one-hour timeout per chapter/final mux.

2.12 Administrative requests
• Story uploads and explicitly requested cover, character sheet, and chapter image generation require the configured adminToken in the X-Story-Admin-Token header. These POST requests return 401 for a missing or incorrect token and 403 if no admin token is configured.
• The browser stores a verified admin token in local storage and reuses it across the artwork dialogs, story uploads, and log viewer on the same origin. A rejected saved token is cleared. A SPA hosted on a different origin remembers a separate token for each target server origin.
• Public story reads, artwork status polling, and lazy image, EPUB, MP3, and ZIP generation remain available without an admin token.

⸻

3. Lazy generation and storage

• `imageQuality` and `imageSize` in `server.conf` default to `low` and `1280x720` (the smallest exact 16:9 resolution permitted by GPT Image 2: both edges divisible by 16 and at least 655,360 pixels). A story's `config.json` can override them for all newly generated JPEG artwork. If the image API requires a different resolution, FFmpeg produces the exact configured dimensions before the server publishes the file.
• Audio generation uses the same Realtime WebSocket transport, narration prompt, 500–1000 character segmentation (preferring paragraph/sentence boundaries), and incremental transcript validation as the SPA. The default model is `gpt-realtime-2.1-mini`, voice `marin`; existing Speech API model names fall back to Realtime mini and unsupported voices fall back to marin. Every response uses conversation none. Significant transcript divergence or repetition triggers a logged response.cancel with its response ID; final transcript validation rejects omissions. Up to two retries per failed segment discard partial audio and retain completed segments. Log individual expected/spoken transcript differences immediately and a chapter-level summary of attempts, retries, suspected repetitions, validation failures and cancels, including failures. Each response supplies 24 kHz, signed 16-bit mono PCM. FFmpeg encodes the complete chapter once to variable-bitrate MP3 (LAME quality 4, `-q:a 4`) and preserves its cover and ID3 metadata. Before MP3 encoding, shorten any continuous PCM break longer than two seconds (every sample differs from its centered 100 ms moving average by at most 0.05 on the normalized -1 to +1 scale for at least one continuous second) to two seconds, including runs across segment boundaries. Preserve the surrounding samples and log the original offset, duration and time removed. Existing MP3s are not re-encoded.
• Per-process promises share in-flight work by story, resource and chapter. Concurrent readers await the same result or error. Failed work can be retried by a subsequent request.
• OpenAI and external commands have five-minute deadlines. An HTTP client waiting for generation receives 504 after fifteen minutes. Shared generation may finish in the background. Closing a download closes its file stream.
• Generate missing chapters in sequence, using prior chapter bodies for context. Normalize repeated leading title headings and descriptions on import, generation and read. Leave existing Markdown on disk untouched.
• Generate audio in bounded chunks. FFmpeg adds tags and available artwork before the final atomic rename. The server may prefetch the following chapter.
• Build ZIP and EPUB downloads to temporary files, then publish and reuse completed archives. The ZIP playlist uses local filenames.
• EPUBs include the cover, saved chapter illustrations, and a Characters section for saved character sheets. The EPUB title includes the subtitle when available. The story description is stored as separate metadata. The server rebuilds a cached EPUB when its metadata or artwork changes.
• EPUB metadata identifies Dreamweaver Talespin as the author and www.stoerr.net as the publisher. The publication date comes from the outline's generation timestamp, with the outline file's timestamp as a fallback for older stories and SPA imports.
• Build the feed per request with the configured baseUrl or localhost and the listening port. HTTP M3U playlists use relative MP3 filenames, just like the ZIP playlist. Enclosure lengths are zero until the audio exists.
• Import a validated version 1 story into a temporary directory, then rename it into place. Duplicate or concurrent imports return 409. Use a new slug for a new version.

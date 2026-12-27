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
• Lazily created, never regenerated:
• stories/{slug}/outline.json
• stories/{slug}/chapters/NNN.md (chapter N, zero-padded)
• stories/{slug}/audio/NNN.mp3
• stories/{slug}/audio/{slug}.m3u (playlist with relative links to all mp3 files)
• stories/{slug}/audio/{slug}.zip (zip with all mp3s, generated via external zip)
• RSS is generated dynamically
• stories/{slug}/cover.jpg (generated cover art from story idea)

{slug} is a short, URL-safe identifier, derived from the title when the story is created and kept stable.

⸻

2. HTTP API

Story-specific endpoints are under /stories/{slug}/….

2.0 Dreamweaver SPA
• GET or HEAD /weaver redirects to /weaver/.
• GET or HEAD /weaver/ serves the browser app from the installation's docs/ directory; the public assets (JavaScript, CSS, icons, prompts, schema, service worker) are served below the same prefix.
• Unknown assets return 404; methods other than GET and HEAD return 405. No server configuration or story files are served by this route.
• The browser app remains client-side. It uses its own OpenAI key in browser localStorage and can upload to the same server via the import endpoint. The original / and /storyindex.html routes remain the story index.
• Server-generated HTML uses a nonce-based Content Security Policy to prevent injected scripts in chapter Markdown from accessing SPA storage on the same origin.

2.0 Import story (server-side creation)
• POST /stories/{slug} with JSON body (version 1 export)
    • Creates stories/{slug}/config.json and outline.json from the provided export payload. Writes provided chapter texts to chapters/NNN.md when present.
    • 201 Created on success.
    • For browser uploads, configure importToken in server.conf and use it in the X-Story-Import-Token header. The import endpoint supports cross-origin POST and OPTIONS when the token is configured; no cookies are used. Use HTTPS for remote browser access.
    • Exports using Browser Voice or Realtime speech use the server's own speech model and voice for downloadable audio.
    • 400 Bad Request on invalid JSON/unsupported version.
    • 409 Conflict if story already exists.

2.0 Global story index
• GET /storyindex.html (or /storyindex)
    • 200 OK + text/html: lists all stories discovered under stories/{slug}/ that contain a config.json, showing title, language, story idea, and whether the outline exists. Links into each /stories/{slug}/index.html. Shows existing cover thumbnails without initiating generation for stories that lack covers.

2.0 Story landing page
• GET /stories/{slug}/ (or /stories/{slug}/index.html)
    • 200 OK + text/html: Generated summary page rendered with Bootstrap (via CDN) in a light pastel style.
    • Shows config.json data, outline (if present), character list, and links to outline.json, feed.rss, and every chapter’s Markdown/HTML/audio paths (even if not yet generated).
    • Includes a “Generate outline” button that calls /stories/{slug}/outline.json; reloads the page when the outline is ready.
    • If the outline exists and the cover is missing, starts cover generation in the background. The page polls for the cover and displays it as soon as it is ready.

2.1 Outline
• GET /stories/{slug}/outline.json

Responses:
• 200 OK + JSON body: outline.json content.
•	404 Not Found if {slug} or config.json is missing.

2.2 Chapter text (Markdown)
• GET /stories/{slug}/chapters/{n}.md

{n} is 1-based, non-padded; server maps to chapters/NNN.md.

Responses:
• 200 OK + text/markdown body: content of chapters/NNN.md.
•	404 Not Found if {slug} or requested chapter index is outside the outline.

2.3 Chapter audio
• GET or HEAD /stories/{slug}/audio/{n}.mp3

Responses:
• GET streams audio/NNN.mp3. A single byte range returns 206, an unsatisfiable range returns 416.
• HEAD returns headers only. Length is available once the MP3 exists.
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

2.6 Audio playlist
• GET /stories/{slug}/audio/{slug}.m3u

Responses:
• 200 OK + audio/x-mpegurl: M3U playlist with absolute entries for every chapter MP3 using baseUrl. Includes #EXTM3U and #EXTINF lines with chapter titles when available.
• 404 Not Found if {slug} or config.json missing.

2.7 Audio archive
• GET /stories/{slug}/audio/{slug}.zip

Responses:
• 200 OK + application/zip: zip containing a relative playlist and all chapter mp3 files (names as 001.mp3, 002.mp3, …).
• 404 Not Found if {slug} or config.json missing.

2.8 Cover image
• GET or HEAD /stories/{slug}/cover.jpg

Responses:
• Existing PNG files from earlier installations are served as image/png and embedded as PNG in new EPUBs. They are never regenerated automatically.
• 200 OK + image/jpeg: generated cover art based on the story idea (model set by imageModel, default gpt-image-2.5-flare).
• 202 Accepted while cover generation is running, with Retry-After. A GET for a missing cover starts generation if the outline exists. A HEAD request only checks availability.
• 404 Not Found if the story or outline is missing, or a HEAD request finds neither a cover nor an active job.

⸻

3. Lazy generation and storage

• Per-process promises share in-flight work by story, resource and chapter. Concurrent readers await the same result or error. Failed work can be retried by a subsequent request.
• OpenAI and external commands have five-minute deadlines. An HTTP client waiting for generation receives 504 after fifteen minutes. Shared generation may finish in the background. Closing a download closes its file stream.
• Generate missing chapters in sequence, using prior chapter bodies for context. Normalize repeated leading title headings and descriptions on import, generation and read. Leave existing Markdown on disk untouched.
• Generate audio in bounded chunks. FFmpeg adds tags and available artwork before the final atomic rename. The server may prefetch the following chapter.
• Build ZIP and EPUB downloads to temporary files, then publish and reuse completed archives. The ZIP playlist uses local filenames.
• Build the feed and HTTP playlist per request with the configured baseUrl or localhost and the listening port. Enclosure lengths are zero until the audio exists.
• Import a validated version 1 story into a temporary directory, then rename it into place. Duplicate or concurrent imports return 409. Use a new slug for a new version.

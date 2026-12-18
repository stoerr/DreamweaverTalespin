# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Read first

- `Requirements.md` is the authoritative spec for the browser app. Read it before coding.
- `AGENTS.md` (and the identical `.github/copilot-instructions.md`) says: do not run the server or test yourself unless explicitly asked, and do not generate summary files.

## Commands

- No build, lint, or test tooling exists. `package.json` has only `start`/`dev`, both running `node dev-server.js`.
- Browser app dev server: `npm start` (serves `docs/` on port 3001, no-cache headers).
- Story server (Node 12+, no npm dependencies): `node testserver/start.js` runs it on port 3100 against the fixture in `testserver/`. Real deployments run `bin/start.sh` / `bin/stop.sh` from a directory containing a `server.conf` (PID in `logs/dreamweaver.pid`, log in `logs/dreamweaver.log`).
- Import a story into a running server: `bin/uploadstory.sh <file|-> [slug]` (reads `url`/`port` and `importToken` from `server.conf` in the cwd).
- `docs/tests/ttstest.html` is a manual browser page for TTS checks; there is no automated test suite.
- Whenever a change touches `.github/workflows/*.yml` or `bin/*.sh`, verify it before reporting done: `actionlint .github/workflows/*.yml` and `shellcheck bin/*.sh` (both from Homebrew). Current state: actionlint passes; shellcheck reports SC2034 (unused `ROOT_DIR`) in `bin/start.sh` line 11.

## Architecture

Two independent implementations of the same product share the prompts and the outline/chapter JSON format:

1. **Browser SPA (`docs/`)**, no server-side component. `index.html` loads `createstory.js` (OpenAI Chat Completions calls, outline/chapter prompt building, outline parsing) before `app.js` (UI state, localStorage, Web Speech and OpenAI TTS playback, reading-position persistence, EPUB/export handling). `app.js` relies on element IDs in `index.html`; keep them in sync. The API key lives in localStorage under `chatgpt_api_key`.

2. **Story server (`storyserver/`)**, a lazy, filesystem-backed HTTP API per `specification/ServerSpec.md`. Requests to `/stories/{slug}/...` map (`mapper.js`) to files under `stories/{slug}/`. Missing resources (outline, chapter N, audio, feed, zip, epub, cover) are generated on demand by `storygen.js`, which calls `openai.js` (the only place the OpenAI HTTPS calls and `OPENAI_API_KEY` are used). Generated files are never regenerated. Chapter and audio generation can run in the background, and locks guard concurrent generation. `server.js` loads `server.conf` from the cwd and the stories directory defaults to `./stories` under that cwd. The server's default prompts are loaded from `docs/prompts/` (`outline.md`, `chapter.md`), so both implementations share them.

`specification/Algorithm.md` describes the generation pipeline (outline, then chapters, then TTS and packaging) in a stack-neutral way. Treat it and `ServerSpec.md` as the reference when changing server behavior.

Note: `AGENTS.md` refers to `prompts/outline.md` at the root, but the files are at `docs/prompts/`.

## Conventions

- Plain JavaScript, no bundler, no transpilation. Keep `storyserver/` free of npm dependencies and compatible with Node 12.
- Every button, textarea, checkbox and its label in `docs/index.html` gets a `title` attribute. Add one to any new control.

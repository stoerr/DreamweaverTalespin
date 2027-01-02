# Story teller

## Basic idea

The basic idea of this project is to create stories and read them aloud.
First, one request establishes the book concept, story details, and main characters from the story prompt.
A second request uses the story prompt and the completed book concept to plan and describe every chapter.
Then the chapters are written in story order. If a later chapter is requested directly, generate any missing
predecessors first, preserving already generated chapters, and stop if a predecessor fails.
The chapters can be read aloud one after another while the next chapter is being prepared in the
background.

## Some UI Details

- There are input fields for system prompts for the outline generation and for the chapter generation.
- The text of each chapter will be displayed and there is a play button for reading that chapter aloud. It is
  highlighted while being read.
- The play button should be disabled when the story is being generated or read. Pressing the play button starts the
  generation, though.
- There is an autoplay switch, which will automatically read the next chapter when the current one is finished. That is
  enabled by default.
- There should be a language selector that influences both the story generation and the text-to-speech voice. (The voice
  names e.g. contain `en-` for english, `de-` for German, etc. - only the voices matching those have to be shown in the
  selector.)
- There should be a dropdown with examples for story ideas just below the story prompt. Selecting one fills the story
  idea input field.
- The voices should be sorted by quality (highest quality first).
- The last story prompt should be stored in local storage and restored on reload - key '
  net.stoerr.aiexperiments.DreamweaverTalespin.storyprompt'. Similarily, store the last voice selection.
- Setting the focus in a text area should enlarge that area to 10 lines. After it loses focus, wait 500 ms before shrinking it, and cancel the shrink if focus returns.
- Show the seven book concept fields in a collapsed Book concept section. Each field has its own collapsed disclosure inside it.
- During reading aloud, the position is often stored in local storage, so that reloading the page continues reading at
  the same chapter and the saved paragraph. Continue starts that paragraph again after stopping, reloading or a playback
  error. While paused, Continue restarts the currently highlighted paragraph; Resume continues the existing audio at
  the paused position. Play starts the selected chapter from its beginning.
- Platform media controls (headsets, lock screen and keyboard) should pause/resume narration with the same state as the
  on-screen controls. Play Realtime narration through a reusable HTML audio element for browser media-session integration.
  For Browser Voice, use a local silent media carrier while playing, paused with speech and released on Stop or completion;
  failure of the optional carrier must not prevent speech.
- In the single-column mobile layout, remove decorative side gutters, keep content within the viewport, and wrap long text or controls.
- During playback (including pause), Previous/Next paragraph (equal-size, mirrored arrow-only colored buttons) jump between the highlighted paragraphs and preserve
  the pause state. Next also goes to the first paragraph of the next chapter; Previous can go to the last paragraph
  of the preceding generated chapter.
- A vertical two-finger swipe snaps the page to the closest title bar or visible current yellow paragraph in that
  direction, aligning its top with the viewport. One-finger scrolling and pinch zoom stay native. Only claim clearly
  parallel vertical motion; do not intercept a pinch or navigation while zoomed.

## Some technical details

- The OpenAI API key is stored in local storage at `chatgpt_api_key`. If that is not present, it is requested from the
  user by `prompt`. It should not be shown in the UI.
- Log outgoing OpenAI API requests in the Activity Log (including Realtime WebSocket events). Preserve the JSON structure
  but shorten string values longer than 80 characters in the middle with `...`. Do not log credentials or change the request.
- For Realtime narration, synthesize independent 500–1000 character segments (shorter only when unavoidable), preferring
  paragraph boundaries, then sentence, then word boundaries. Preserve the original text and offsets. Always use
  `conversation: none` and instruct the model to repeat the supplied text exactly once without additions or omissions.
  Compare each incoming output-audio-transcript delta against the original text prefix; cancel a clearly divergent or
  repetitive response with `response.cancel` and its response ID, log the rejection, and discard its buffered audio.
  Validate the complete transcript for omissions and deviations before playback or storage, and limit retries.
  Log each newly observed normalized transcript difference immediately, with source and spoken excerpts (maximum 80
  characters each). At the end of chapter narration, including interruption/failure, log counts of generation
  attempts, completed responses, retries, differences, suspected repetition attempts, validation rejections and cancels.
  Do not remove intentional repeated text. Before encoding server-generated chapter MP3s, treat a continuous second as a break when every normalized PCM sample
  differs from its centered 100 ms moving average by at most 0.05. Shorten uninterrupted breaks longer than two
  seconds to two seconds, including across segment boundaries.
  Log the original offset, duration and amount removed.
- MP3s carry ID3v2.3 title, album, artist and track tags, plus available book-cover and corresponding chapter-illustration pictures.
  When creating MP3s, embed the available original narration text in USLT for the intro and chapter tracks. With local
  transcription configured, add SYLT using the same text and timing aligned to the MP3 itself.
  Expose the video's title/subtitle/short-description narration as audio/000.mp3 with track number 0 and book-cover art.
  Reuse the cached video-introduction narration, and include 000.mp3 first in audio playlists, RSS and the all-audio ZIP.
  M3U playlists use relative filenames (000.mp3, 001.mp3, etc.) for both HTTP access and ZIP downloads.
  New all-audio ZIPs include the available book cover as cover.jpg at the archive root.
- Add book titles and subtitles to cover title cards with OpenAI image editing, using the original cover as a reference.
  Cache the separate edited image for the video introduction and story list; keep the original cover unchanged.
  Do not render cover titles with FFmpeg.
- Video exports embed navigation chapters for the introduction and every story chapter. Use the rendered
  segment durations for the chapter boundaries and offer a separate chapter list for the YouTube description.
  When subtitles are enabled, use the original narration text for both the selectable MP4 track and
  the SRT file. Use speech recognition only to align that text to the rendered audio and estimate times
  between matched words. For existing recordings without a saved narration script, use the chapter text
  when available.
  Configure local transcription with `subtitleVenv=.venv` in server.conf, relative to the application
  installation directory. Run the interpreter from that environment.
- Create missing story files on demand. Only the MP4 may be replaced automatically.
  Reuse existing audio (including the intro PCM), ZIP, EPUB, playlists, SRT and YouTube chapter files.
  Keep existing images, including the title card, until explicitly replaced. Missing named character sheets may
  still be generated from legacy numbered portraits.
  Each MP4 render computes its embedded chapters and subtitles from the sources used in that render.
- It's done serverless in HTML+CSS+JavaScript.
- We will use the OpenAI APIs. And bootstrap for formatting, imported from CDN.
- For the development server the files are served from directory docs/.
- For the book outline use this JSON format.

```json
{
  "title": "the book title",
  "subtitle": "the book subtitle",
  "desiredLastingImpact": "what stays with the reader after finishing",
  "uniqueSellingProposition": "what distinguishes this book",
  "fictionalEnthusiasticReaderReview": "an imagined enthusiastic reader's review",
  "fictionalLiteraryAwardJuryStatement": "an imagined literary award jury's statement",
  "emotionalArc": "how the reader's emotions change over the book",
  "readerExpectations": "where expectations are fulfilled, exceeded, or subverted",
  "unforgettableKeyScenes": "memorable scenes and their significance",
  "description": "a short description of the book",
  "storyDetails": "four to six substantial paragraphs on the setting, stakes, turning points, subplots, character arcs, and ending",
  "characters": [
    {
      "name": "the character's name",
      "description": "a short description of the character's main traits",
      "characterDetails": "a detailed profile of their background, motivations, relationships, and development"
    }
  ],
  "chapters": [
    {
      "chaptertitle": "title of the chapter",
      "chaptershortdescription": "one sentence short description of the chapter starting with where",
      "chapterdetails": "one paragraph detailed description of the chapter, including what happens and who is involved"
    }
    /** other chapters **/
  ]
}
```

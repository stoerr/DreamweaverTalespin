const fs = require('fs/promises');
const path = require('path');
const {runTool} = require('./media');
const {SAMPLE_RATE} = require('../docs/realtime-speech');
const {createHash} = require('crypto');
const {transcribeVideo, chapterTimeline, chapterMetadata, youtubeChapters, srt} = require('./video-captions');

// Static chapter illustrations: encode at their default native HD resolution.
// Longer keyframe intervals reduce repeated full-image frames. The small server
// renders one chapter at a time, with a bounded encoder thread count.
// Rebuild older exports to include the chapter markers and companion files.
const VIDEO_FORMAT_VERSION = 5;
const CHAPTER_PAUSE_MS = 2000;
const VIDEO_TIMEOUT = 60 * 60 * 1000;
const FIT_FILTER = 'scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,' +
    'pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1';
const VIDEO_FILTER = FIT_FILTER + ',format=yuv420p,fps=24';

function bookIntro(outline, config, slug) {
    const clean = value => typeof value === 'string' ? value.replace(/[\u0000\s]+/gu, ' ').trim() : '';
    const title = clean(outline.title) || clean(config.title) || slug;
    const subtitle = clean(outline.subtitle) || clean(config.subtitle);
    const description = clean(outline.description) || clean(config.description);
    const text = [title, subtitle, description].filter(Boolean).join('\n\n');
    return {title, subtitle, text};
}

function introNarrationKey(intro, config) {
    return createHash('sha256').update(JSON.stringify([intro.text, config.ttsModel, config.voice,
        config.ttsInstructions || ''])).digest('hex');
}

function chapterVideoArgs(image, audio, output, {intro = false} = {}) {
    return [
        '-nostdin', '-loglevel', 'error',
        '-loop', '1', '-framerate', '1', '-i', image,
        ...(intro ? ['-f', 's16le', '-ar', String(SAMPLE_RATE), '-ac', '1'] : []), '-i', audio,
        // MP3s may have attached cover art: map only their audio stream.
        '-map', '0:v:0', '-map', '1:a:0', '-map_metadata', '-1', '-map_chapters', '-1',
        '-vf', VIDEO_FILTER, '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'stillimage',
        '-crf', '21', '-g', '240', '-threads:v', '2', '-pix_fmt', 'yuv420p',
        ...(intro ? [] : ['-af', 'adelay=' + CHAPTER_PAUSE_MS + ':all=1']),
        '-c:a', 'aac', '-b:a', '80k', '-ac', '1', '-ar', '48000',
        '-shortest', output
    ];
}

function concatVideoArgs(output, title, {captions = false} = {}) {
    return [
        '-nostdin', '-loglevel', 'error', '-f', 'concat', '-safe', '1', '-i', 'chapters.txt',
        '-f', 'ffmetadata', '-i', 'chapters.ffmetadata',
        ...(captions ? ['-f', 'srt', '-i', 'captions.srt'] : []),
        '-map', '0:v:0', '-map', '0:a:0', '-map_metadata:g', '-1', '-map_chapters', '1',
        '-c', 'copy',
        ...(captions ? ['-map', '2:s:0', '-c:s', 'mov_text', '-disposition:s:0', '0'] : []),
        '-metadata', 'title=' + title, '-movflags', '+faststart', output
    ];
}

function videoEncoderArgs() {
    // Title text is supplied by OpenAI; only the media encoders are required.
    return [
        '-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=s=16x16:r=24',
        '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', '0.1',
        '-c:v', 'libx264', '-c:a', 'aac', '-f', 'null', '-'
    ];
}

async function checkVideoEncoder(cwd, python) {
    await runTool('ffprobe', ['-version'], cwd);
    await runTool('ffmpeg', videoEncoderArgs(), cwd);
    if (python) await runTool(python, ['-c', 'import faster_whisper'], cwd);
}

function titleCardPrompt(intro) {
    return 'Edit the attached book cover illustration into a 16:9 audiobook opening title card. ' +
        'Preserve the original artwork, composition, characters, and colors as closely as possible. ' +
        'Add highly legible, accurately spelled typography, with an unobtrusive dark translucent band where needed. ' +
        'Keep all typography well within the central 80% of the image so it will not be cropped. ' +
        'Render only the following exact title and, if supplied, subtitle. Preserve their original language, punctuation and capitalization; ' +
        'do not translate, paraphrase, add labels, or add any other text.\n' +
        JSON.stringify({title: intro.title, ...(intro.subtitle ? {subtitle: intro.subtitle} : {})});
}

function titleCardCacheKey(intro, coverVersion, config) {
    return createHash('sha256').update(JSON.stringify(['openai-title-card-v1', titleCardPrompt(intro), coverVersion,
        config.imageModel, config.imageQuality, '1280x720'])).digest('hex');
}

async function snapshot(source, target) {
    try {
        await fs.link(source, target);
    } catch (error) {
        if (!['EXDEV', 'EPERM', 'EOPNOTSUPP'].includes(error.code)) throw error;
        await fs.copyFile(source, target);
    }
}

async function segmentDuration(file, dir) {
    const result = await runTool('ffprobe', ['-v', 'error', '-show_entries', 'format=duration',
        '-of', 'default=noprint_wrappers=1:nokey=1', file], dir);
    const duration = Math.round(Number(result.trim()) * 1_000_000);
    if (!Number.isSafeInteger(duration) || duration <= 0) throw new Error('Invalid video segment duration: ' + file);
    return duration;
}

async function publishVideo(file, chapters, {title, intro, chaptersFile, subtitlesFile, python, language, onProgress, beforePublish}) {
    if (!chapters.length) throw new Error('No chapters for video');
    const dir = await fs.mkdtemp(path.join(path.dirname(file), '.video-'));
    try {
        // Images are looped by FFmpeg and may otherwise be reopened after an
        // administrator regenerates them. Take filesystem snapshots first.
        for (const [i, chapter] of chapters.entries()) {
            await snapshot(chapter.image, path.join(dir, 'image-' + i + '.jpg'));
            await snapshot(chapter.audio, path.join(dir, 'audio-' + i + '.mp3'));
        }
        // Render the title card once, then encode the intro with the same
        // stream parameters as the chapters for lossless MP4 concatenation.
        await snapshot(intro.audio, path.join(dir, 'intro.pcm'));
        // The OpenAI-edited card already contains the title and subtitle.
        await snapshot(intro.titleCard, path.join(dir, 'title-card.jpg'));
        await runTool('ffmpeg', chapterVideoArgs('title-card.jpg', 'intro.pcm', 'intro.mp4', {intro: true}), dir, VIDEO_TIMEOUT);
        const parts = [{file: 'intro.mp4', title: 'Introduction', text: intro.text}];
        for (let i = 0; i < chapters.length; i++) {
            const output = 'chapter-' + i + '.mp4';
            onProgress(i, chapters.length);
            await runTool('ffmpeg', chapterVideoArgs('image-' + i + '.jpg', 'audio-' + i + '.mp3', output), dir, VIDEO_TIMEOUT);
            parts.push({file: output, title: chapters[i].title, text: chapters[i].text, speechOffset: CHAPTER_PAUSE_MS});
            // The chapter inputs are no longer needed, even for long stories.
            await fs.rm(path.join(dir, 'image-' + i + '.jpg'));
            await fs.rm(path.join(dir, 'audio-' + i + '.mp3'));
        }
        for (const part of parts) part.duration = await segmentDuration(part.file, dir);
        const timeline = chapterTimeline(parts);
        const entries = timeline.map(part => "file '" + part.file + "'\nduration " + (part.duration / 1_000_000).toFixed(6));
        await fs.writeFile(path.join(dir, 'chapters.txt'), entries.join('\n') + '\n');
        await fs.writeFile(path.join(dir, 'chapters.ffmetadata'), chapterMetadata(timeline));
        await fs.writeFile(path.join(dir, 'youtube-chapters.txt'), youtubeChapters(timeline));
        if (python) {
            // Captioning can run for the length of a whole audiobook on CPU.
            const durationMs = timeline.at(-1).end;
            const tracks = await transcribeVideo(python, parts.map(part => part.file), language, dir,
                Math.min(2_147_483_647, VIDEO_TIMEOUT + 3 * durationMs));
            const captions = srt(tracks, timeline);
            if (!captions) throw new Error('The rendered video produced no timed subtitles');
            await fs.writeFile(path.join(dir, 'captions.srt'), captions);
        }
        onProgress(chapters.length, chapters.length);
        await runTool('ffmpeg', concatVideoArgs('complete.mp4', title, {captions: Boolean(python)}), dir, VIDEO_TIMEOUT);
        // Never publish a stale render if a source changed during encoding.
        await beforePublish();
        await fs.rename(path.join(dir, 'youtube-chapters.txt'), chaptersFile);
        if (python) await fs.rename(path.join(dir, 'captions.srt'), subtitlesFile);
        await fs.rename(path.join(dir, 'complete.mp4'), file);
    } finally {
        await fs.rm(dir, {recursive: true, force: true});
    }
}

module.exports = {VIDEO_FORMAT_VERSION, CHAPTER_PAUSE_MS, bookIntro, introNarrationKey,
    titleCardPrompt, titleCardCacheKey, chapterVideoArgs, concatVideoArgs, videoEncoderArgs,
    checkVideoEncoder, publishVideo};

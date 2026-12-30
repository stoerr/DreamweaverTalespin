const fs = require('fs/promises');
const path = require('path');
const {runTool} = require('./media');
const {SAMPLE_RATE} = require('../docs/realtime-speech');
const {createHash} = require('crypto');

// Static chapter illustrations: encode at their default native HD resolution.
// Longer keyframe intervals reduce repeated full-image frames. The small server
// renders one chapter at a time, with a bounded encoder thread count.
// Rebuild older MP4s whose opening card may contain locally rendered text.
const VIDEO_FORMAT_VERSION = 3;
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

function concatVideoArgs(output, title) {
    return [
        '-nostdin', '-loglevel', 'error', '-f', 'concat', '-safe', '1', '-i', 'chapters.txt',
        '-map', '0:v:0', '-map', '0:a:0', '-map_metadata', '-1', '-map_chapters', '-1',
        '-c', 'copy', '-metadata', 'title=' + title, '-movflags', '+faststart', output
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

async function checkVideoEncoder(cwd) {
    await runTool('ffmpeg', videoEncoderArgs(), cwd);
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

async function publishVideo(file, chapters, {title, intro, onProgress, beforePublish}) {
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
        const entries = ["file 'intro.mp4'"];
        for (let i = 0; i < chapters.length; i++) {
            const output = 'chapter-' + i + '.mp4';
            onProgress(i, chapters.length);
            await runTool('ffmpeg', chapterVideoArgs('image-' + i + '.jpg', 'audio-' + i + '.mp3', output), dir, VIDEO_TIMEOUT);
            entries.push("file '" + output + "'");
            // The chapter inputs are no longer needed, even for long stories.
            await fs.rm(path.join(dir, 'image-' + i + '.jpg'));
            await fs.rm(path.join(dir, 'audio-' + i + '.mp3'));
        }
        onProgress(chapters.length, chapters.length);
        await fs.writeFile(path.join(dir, 'chapters.txt'), entries.join('\n') + '\n');
        await runTool('ffmpeg', concatVideoArgs('complete.mp4', title), dir, VIDEO_TIMEOUT);
        // Never publish a stale render if a source changed during encoding.
        await beforePublish();
        await fs.rename(path.join(dir, 'complete.mp4'), file);
    } finally {
        await fs.rm(dir, {recursive: true, force: true});
    }
}

module.exports = {VIDEO_FORMAT_VERSION, CHAPTER_PAUSE_MS, bookIntro, introNarrationKey,
    titleCardPrompt, titleCardCacheKey, chapterVideoArgs, concatVideoArgs, videoEncoderArgs,
    checkVideoEncoder, publishVideo};

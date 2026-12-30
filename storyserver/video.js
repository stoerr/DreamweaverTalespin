const fs = require('fs/promises');
const path = require('path');
const {runTool} = require('./media');

// Static chapter illustrations: encode at their default native HD resolution.
// Longer keyframe intervals reduce repeated full-image frames. The small server
// renders one chapter at a time, with a bounded encoder thread count.
const VIDEO_FORMAT_VERSION = 1;
const VIDEO_TIMEOUT = 60 * 60 * 1000;
const VIDEO_FILTER = 'scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,' +
    'pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,format=yuv420p,fps=24';

function chapterVideoArgs(image, audio, output) {
    return [
        '-nostdin', '-loglevel', 'error',
        '-loop', '1', '-framerate', '1', '-i', image, '-i', audio,
        // MP3s may have attached cover art: map only their audio stream.
        '-map', '0:v:0', '-map', '1:a:0', '-map_metadata', '-1', '-map_chapters', '-1',
        '-vf', VIDEO_FILTER, '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'stillimage',
        '-crf', '21', '-g', '240', '-threads:v', '2', '-pix_fmt', 'yuv420p',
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

async function checkVideoEncoder(cwd) {
    // Detect absent H.264/AAC encoders before starting any paid audio jobs.
    await runTool('ffmpeg', [
        '-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=s=16x16:r=24',
        '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', '0.1',
        '-c:v', 'libx264', '-c:a', 'aac', '-f', 'null', '-'
    ], cwd);
}

async function snapshot(source, target) {
    try {
        await fs.link(source, target);
    } catch (error) {
        if (!['EXDEV', 'EPERM', 'EOPNOTSUPP'].includes(error.code)) throw error;
        await fs.copyFile(source, target);
    }
}

async function publishVideo(file, chapters, {title, onProgress, beforePublish}) {
    if (!chapters.length) throw new Error('No chapters for video');
    const dir = await fs.mkdtemp(path.join(path.dirname(file), '.video-'));
    try {
        // Images are looped by FFmpeg and may otherwise be reopened after an
        // administrator regenerates them. Take filesystem snapshots first.
        for (const [i, chapter] of chapters.entries()) {
            await snapshot(chapter.image, path.join(dir, 'image-' + i + '.jpg'));
            await snapshot(chapter.audio, path.join(dir, 'audio-' + i + '.mp3'));
        }
        const entries = [];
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

module.exports = {VIDEO_FORMAT_VERSION, chapterVideoArgs, concatVideoArgs, checkVideoEncoder, publishVideo};

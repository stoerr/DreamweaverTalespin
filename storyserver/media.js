const fs = require('fs');
const path = require('path');
const {promisify} = require('util');
const execFile = promisify(require('child_process').execFile);
const {SAMPLE_RATE} = require('../docs/realtime-speech');
const {writeMp3Transcript} = require('./mp3-transcript');
const filename = index => String(index).padStart(3, '0') + '.mp3';
const MAX_PAUSE_SECONDS = 2;
// Samples are normalized to [-1, 1). A break has no deviation greater
// than 0.05 from its centered 100 ms moving average for at least one
// continuous second. Only runs longer than MAX_PAUSE_SECONDS are trimmed.
const SILENCE_WINDOW_SAMPLES = Math.round(SAMPLE_RATE * 0.1);
const SILENCE_DEVIATION = 0.05 * 32768;

function playlist(outline) {
    const lines = ['#EXTM3U', '#EXTINF:-1,Introduction', filename(0)];
    outline.chapters.forEach((ch, i) => {
        const title = ch.chaptertitle || ch.title || ('Chapter ' + (i + 1));
        lines.push('#EXTINF:-1,' + title.replace(/[\r\n]+/g, ' '), filename(i + 1));
    });
    return lines.join('\n') + '\n';
}

async function mediaResponse(file, method, range, contentType) {
    const {size} = await fs.promises.stat(file);
    const headers = {'Content-Type': contentType, 'Accept-Ranges': 'bytes', 'Content-Length': size};
    if (method === 'HEAD') return {statusCode: 200, headers};
    // Ignore unsupported units and multipart requests, returning the full file.
    const match = range && /^bytes=(\d*)-(\d*)$/i.exec(range);
    if (!match) return {statusCode: 200, headers, bodyStream: fs.createReadStream(file)};
    const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
    if (start > end || start >= size) {
        return {statusCode: 416, headers: {'Content-Range': 'bytes */' + size, 'Accept-Ranges': 'bytes'}};
    }
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
    headers['Content-Length'] = end - start + 1;
    return {statusCode: 206, headers, bodyStream: fs.createReadStream(file, {start, end})};
}

function audioResponse(file, method, range) {
    return mediaResponse(file, method, range, 'audio/mpeg');
}

async function runTool(command, args, cwd, timeout = 300000) {
    const {stdout} = await execFile(command, args, {cwd, timeout, killSignal: 'SIGKILL'});
    return stdout;
}

let captionSupport;
function canRenderImageCaption() {
    if (!captionSupport) {
        // Verify the filter and its default font before spending an image request on an uncaptioned sheet.
        captionSupport = execFile('ffmpeg', [
            '-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=s=32x32',
            '-vf', 'drawtext=text=Caption', '-frames:v', '1', '-f', 'null', '-'
        ], {timeout: 5000, killSignal: 'SIGKILL'}).then(() => true, () => false);
    }
    return captionSupport;
}

async function publishImage(file, image, {width, height, caption}) {
    const dir = await fs.promises.mkdtemp(path.join(path.dirname(file), '.image-'));
    try {
        await fs.promises.writeFile(path.join(dir, 'source.jpg'), image);
        const filters = [
            `scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos`,
            `crop=${width}:${height}:exact=1`, 'setsar=1', 'format=yuvj444p'
        ];
        if (caption) {
            const text = caption.replace(/[\u0000\r\n\t]+/g, ' ');
            const bandHeight = Math.max(1, Math.round(height * 0.115));
            const bandTop = height - bandHeight;
            const fontSize = Math.max(1, Math.floor(Math.min(bandHeight / 2, width * 0.92 / [...text].length)));
            await fs.promises.writeFile(path.join(dir, 'caption.txt'), text, 'utf8');
            filters.push(`drawbox=x=0:y=${bandTop}:w=${width}:h=${bandHeight}:color=0xf8f2e8:t=fill`,
                `drawtext=textfile=caption.txt:expansion=none:fontcolor=0x242630:fontsize=${fontSize}:x=(w-tw)/2:y=${bandTop}+(${bandHeight}-th)/2`);
        }
        await runTool('ffmpeg', [
            '-nostdin', '-loglevel', 'error', '-i', 'source.jpg', '-vf', filters.join(','),
            '-frames:v', '1', '-pix_fmt', 'yuvj444p', '-q:v', '2', '-update', '1', 'output.jpg'
        ], dir);
        await fs.promises.rename(path.join(dir, 'output.jpg'), file);
    } finally {
        await fs.promises.rm(dir, {recursive: true, force: true});
    }
}

function shortenSilences(pcm, onTrim = () => {}) {
    if (pcm.length % 2 !== 0) throw new Error('Invalid 16-bit PCM sample length');
    const total = pcm.length / 2;
    const maxPause = SAMPLE_RATE * MAX_PAUSE_SECONDS;
    const keepBefore = Math.floor(maxPause / 2);
    const pieces = [];
    let quietStart = -1;
    let keepFrom = 0;
    // Maintain the centered moving average using a sliding sum. At the ends,
    // use only existing samples, so artificial zero padding cannot hide a break.
    const halfWindow = Math.floor(SILENCE_WINDOW_SAMPLES / 2);
    let windowStart = 0, windowEnd = 0, sum = 0;
    for (let i = 0; i <= total; i++) {
        let quiet = false;
        if (i < total) {
            const start = Math.max(0, i - halfWindow);
            const end = Math.min(total, i + SILENCE_WINDOW_SAMPLES - halfWindow);
            while (windowEnd < end) sum += pcm.readInt16LE(2 * windowEnd++);
            while (windowStart < start) sum -= pcm.readInt16LE(2 * windowStart++);
            const average = sum / (windowEnd - windowStart);
            quiet = Math.abs(pcm.readInt16LE(2 * i) - average) <= SILENCE_DEVIATION;
        }
        if (quiet) {
            if (quietStart < 0) quietStart = i;
            continue;
        }
        if (quietStart >= 0 && i - quietStart > maxPause) {
            // Remove the middle of the quiet run; preserve the natural
            // transitions at both boundaries. Offsets refer to original PCM.
            const cutFrom = quietStart + keepBefore;
            const cutTo = i - (maxPause - keepBefore);
            pieces.push(pcm.subarray(2 * keepFrom, 2 * cutFrom));
            keepFrom = cutTo;
            onTrim({startSeconds: quietStart / SAMPLE_RATE, originalSeconds: (i - quietStart) / SAMPLE_RATE,
                removedSeconds: (cutTo - cutFrom) / SAMPLE_RATE});
        }
        quietStart = -1;
    }
    if (!pieces.length) return pcm;
    pieces.push(pcm.subarray(2 * keepFrom));
    return Buffer.concat(pieces);
}

function mp3Args(input, output, index, config, {cover, illustration, copyAudio = false} = {}) {
    const args = ['-nostdin', '-loglevel', 'error'];
    if (!copyAudio) args.push('-f', 's16le', '-ar', String(SAMPLE_RATE), '-ac', '1');
    args.push('-i', input);
    const images = [
        ...(cover ? [{file: cover, title: 'Book cover', type: 'Cover (front)'}] : []),
        ...(illustration ? [{file: illustration, title: 'Chapter illustration', type: 'Illustration'}] : [])
    ];
    for (const image of images) args.push('-i', image.file);
    // Drop old APIC streams and replace them with the current artwork.
    args.push('-map', '0:a:0', '-c:a', copyAudio ? 'copy' : 'libmp3lame');
    if (!copyAudio) args.push('-q:a', '4');
    args.push('-id3v2_version', '3');
    for (const [i, image] of images.entries()) {
        args.push('-map', (i + 1) + ':v:0', '-c:v:' + i, 'copy', '-disposition:v:' + i, 'attached_pic',
            '-metadata:s:v:' + i, 'title=' + image.title, '-metadata:s:v:' + i, 'comment=' + image.type);
    }
    const title = config.trackTitle || (config.title ? config.title + ' - ' : '') +
        (index === 0 ? 'Introduction' : 'Chapter ' + index);
    args.push('-metadata', 'track=' + index, '-metadata', 'title=' + title);
    if (config.title) args.push('-metadata', 'album=' + config.title);
    if (config.author) args.push('-metadata', 'artist=' + config.author);
    return [...args, output];
}

async function stageArtwork(dir, cover, illustration) {
    const artwork = {};
    for (const [name, source] of Object.entries({cover, illustration})) {
        if (!source) continue;
        const target = path.join(dir, name + '.jpg');
        await fs.promises.copyFile(source, target);
        artwork[name] = target;
    }
    return artwork;
}

async function finishMp3(tagged, file, config, dir) {
    if (!config.transcript?.text) {
        await fs.promises.rename(tagged, file);
        return;
    }
    const output = path.join(dir, 'transcript.mp3');
    const {text, language, getCues} = config.transcript;
    const cues = await getCues?.(tagged, dir);
    await writeMp3Transcript(tagged, output, {text, language, cues});
    await fs.promises.rename(output, file);
}

async function retagMp3(file, index, config, cover, illustration) {
    const dir = await fs.promises.mkdtemp(path.join(path.dirname(file), '.audio-tags-'));
    try {
        const artwork = await stageArtwork(dir, cover, illustration);
        const tagged = path.join(dir, 'tagged.mp3');
        await runTool('ffmpeg', mp3Args(file, tagged, index, config, {...artwork, copyAudio: true}), dir);
        await finishMp3(tagged, file, config, dir);
    } finally {
        await fs.promises.rm(dir, {recursive: true, force: true});
    }
}

async function publishMp3(file, parts, index, config, cover, illustration) {
    const dir = await fs.promises.mkdtemp(path.join(path.dirname(file), '.audio-'));
    try {
        const tagged = path.join(dir, 'tagged.mp3');
        // Realtime supplies signed 16-bit little-endian mono PCM. Concatenate
        // samples before encoding so there is no MP3 padding between paragraphs.
        // Scan the whole chapter so a pause spanning two independently
        // synthesized segments is shortened just like any other long pause.
        const pcm = shortenSilences(Buffer.concat(parts), ({startSeconds, originalSeconds, removedSeconds}) => {
            console.info('Realtime narration pause [' + (config.slug || config.title || 'story') + ', chapter ' + index +
                '] at ' + startSeconds.toFixed(3) + 's (original PCM): ' + originalSeconds.toFixed(3) + 's -> ' +
                MAX_PAUSE_SECONDS.toFixed(3) + 's (removed ' + removedSeconds.toFixed(3) + 's)');
        });
        await fs.promises.writeFile(path.join(dir, 'source.pcm'), pcm);
        const artwork = await stageArtwork(dir, cover, illustration);
        await runTool('ffmpeg', mp3Args('source.pcm', tagged, index, config, artwork), dir);
        await finishMp3(tagged, file, config, dir);
    } finally {
        await fs.promises.rm(dir, {recursive: true, force: true});
    }
}

module.exports = {playlist, audioResponse, mediaResponse, runTool, canRenderImageCaption, publishImage,
    publishMp3, retagMp3, shortenSilences};

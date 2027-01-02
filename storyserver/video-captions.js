const fs = require('fs/promises');
const path = require('path');
const {runTool} = require('./media');

// A model instance is memory-intensive. Share one transcription slot across
// MP3 and MP4 requests on the story server.
let transcriptionQueue = Promise.resolve();

function transcribeVideo(python, files, language, dir, timeout) {
    const job = transcriptionQueue.then(() => transcribe(python, files, language, dir, timeout));
    transcriptionQueue = job.catch(() => {});
    return job;
}

async function transcribe(python, files, language, dir, timeout) {
    const code = String(language || '').toLowerCase().split(/[-_]/)[0];
    await fs.writeFile(path.join(dir, 'transcription-input.json'), JSON.stringify({
        files, language: /^[a-z]{2}$/.test(code) ? code : null
    }));
    await runTool(python, [path.join(__dirname, 'transcribe-video.py'),
        'transcription-input.json', 'transcription-output.json'], dir, timeout);
    const tracks = JSON.parse(await fs.readFile(path.join(dir, 'transcription-output.json'), 'utf8'));
    if (!Array.isArray(tracks) || tracks.length !== files.length || !tracks.every(Array.isArray))
        throw new Error('Invalid video transcription result');
    return tracks;
}

const segmenter = new Intl.Segmenter(undefined, {granularity: 'word'});
const normalize = value => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');

function sourceTokens(text) {
    const words = [...segmenter.segment(text)].filter(word => word.isWordLike);
    if (!words.length) return text ? [{key: '', text}] : [];
    return words.map((word, i) => ({
        key: normalize(word.segment),
        // Keep the original spelling, punctuation and spaces between words.
        text: text.slice(i === 0 ? 0 : word.index, words[i + 1]?.index ?? text.length)
    }));
}

function speechTokens(words) {
    const tokens = [];
    for (const word of words) {
        if (typeof word.text !== 'string' || !Number.isFinite(word.start) ||
            !Number.isFinite(word.end) || word.end <= word.start) continue;
        const keys = [...segmenter.segment(word.text)].filter(part => part.isWordLike)
            .map(part => normalize(part.segment)).filter(Boolean);
        if (!keys.length) continue;
        const length = (word.end - word.start) / keys.length;
        keys.forEach((key, i) => tokens.push({key, start: word.start + i * length, end: word.start + (i + 1) * length}));
    }
    return tokens;
}

function timingAnchors(source, spoken) {
    const triple = (tokens, i) => tokens.slice(i, i + 3).map(token => token.key).join('\u0000');
    const positions = new Map();
    for (let i = 0; i + 2 < spoken.length; i++) {
        const key = triple(spoken, i);
        positions.set(key, positions.has(key) ? null : i);
    }
    const anchors = [];
    let cursor = 0;
    for (let i = 0; i < source.length && cursor < spoken.length; i++) {
        if (!source[i].key) continue;
        let match = cursor;
        if (source[i].key !== spoken[cursor].key) {
            // After a mismatch, require a matching phrase to skip recognized words.
            match = -1;
            for (let j = cursor + 1; j < Math.min(cursor + 12, spoken.length - 1); j++) {
                if (source[i].key === spoken[j].key && source[i + 1]?.key === spoken[j + 1].key) {
                    match = j;
                    break;
                }
            }
            if (match < 0 && i + 2 < source.length) {
                const unique = positions.get(triple(source, i));
                if (Number.isInteger(unique) && unique >= cursor) match = unique;
            }
        }
        if (match < 0) continue;
        anchors.push({index: i, ...spoken[match]});
        cursor = match + 1;
    }
    return anchors;
}

function timeSource(section, words) {
    const source = sourceTokens((section.text || '').trim());
    const duration = section.end - section.start;
    let time = Math.min(duration, section.speechOffset || 0);
    let first = 0;

    function fillGap(until, end) {
        const gap = until - first;
        for (let i = 0; i < gap; i++) {
            const token = source[first + i];
            token.start = Math.round(time + (end - time) * i / gap);
            token.end = Math.round(time + (end - time) * (i + 1) / gap);
        }
    }

    for (const anchor of timingAnchors(source, speechTokens(words))) {
        const start = Math.max(time, Math.round(anchor.start));
        const end = Math.min(duration, Math.round(anchor.end));
        if (end <= start) continue;
        fillGap(anchor.index, start);
        Object.assign(source[anchor.index], {start, end});
        first = anchor.index + 1;
        time = end;
    }
    fillGap(source.length, duration);
    return source;
}

function subtitleCues(tracks, timeline) {
    const cues = [];
    for (const [i, section] of timeline.entries()) {
        let current;
        let pending = '';
        for (const word of timeSource(section, tracks[i])) {
            pending += word.text.replace(/\s+/gu, ' ');
            const start = section.start + word.start;
            const end = section.start + word.end;
            if (start >= end) continue; // Carry untimed source text into the next cue.
            const fragment = pending;
            pending = '';
            if (current) {
                const lastLine = current.lines.at(-1);
                const fits = Array.from(lastLine + fragment).length <= 42;
                if (start - current.end <= 650 && end - current.start <= 6000 &&
                    (fits || current.lines.length < 2)) {
                    if (fits) current.lines[current.lines.length - 1] += fragment;
                    else current.lines.push(fragment.trimStart());
                    current.end = Math.max(current.end, end);
                    continue;
                }
            }
            current = {start, end, lines: [fragment.trimStart()]};
            cues.push(current);
        }
        if (pending && current) current.lines[current.lines.length - 1] += pending;
    }
    return cues;
}

async function mp3SubtitleCues(python, file, text, language, dir) {
    const seconds = Number((await runTool('ffprobe', ['-v', 'error', '-show_entries', 'format=duration',
        '-of', 'default=noprint_wrappers=1:nokey=1', file], dir)).trim());
    const end = Math.round(seconds * 1000);
    if (!Number.isSafeInteger(end) || end <= 0 || end > 0xffffffff) throw new Error('Invalid MP3 duration for timed text');
    const timeout = Math.min(2_147_483_647, 600_000 + 3 * end);
    const tracks = await transcribeVideo(python, [file], language, dir, timeout);
    return tracks[0].length ? subtitleCues(tracks, [{start: 0, end, text}]) : [];
}

function clock(ms) {
    const seconds = Math.floor(ms / 1000);
    return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
        .map(value => String(value).padStart(2, '0')).join(':');
}

function srt(tracks, timeline) {
    const timestamp = ms => clock(ms) + ',' + String(ms % 1000).padStart(3, '0');
    return subtitleCues(tracks, timeline).map(({start, end, lines}, i) =>
        (i + 1) + '\n' + timestamp(start) + ' --> ' + timestamp(end) + '\n' +
        lines.map(line => line.trimEnd().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')).join('\n') + '\n'
    ).join('\n');
}

function chapterTimeline(parts) {
    let offset = 0;
    return parts.map(part => {
        const start = Math.round(offset / 1000);
        offset += part.duration; // Sum measured microseconds before rounding.
        return {...part, start, end: Math.round(offset / 1000),
            title: part.title.replace(/[\u0000-\u001f]+/g, ' ').trim()};
    });
}

function chapterMetadata(timeline) {
    const escape = value => value.replace(/[\\=;#]/g, '\\$&');
    return ';FFMETADATA1\n' + timeline.map(({start, end, title}) =>
        '[CHAPTER]\nTIMEBASE=1/1000\nSTART=' + start + '\nEND=' + end + '\ntitle=' + escape(title) + '\n'
    ).join('');
}

function youtubeChapters(timeline) {
    const groups = [];
    for (const part of timeline) {
        const last = groups.at(-1);
        if (last && part.start - last.start < 10000) {
            last.title += ' / ' + part.title;
        } else {
            groups.push({start: part.start, title: part.title});
        }
    }
    if (groups.length > 1 && timeline.at(-1).end - groups.at(-1).start < 10000) {
        const short = groups.pop();
        groups.at(-1).title += ' / ' + short.title;
    }
    const note = groups.length < 3
        ? 'YouTube requires at least three chapters of at least 10 seconds. These timestamps are for reference.\n\n' : '';
    return note + groups.map(({start, title}) => clock(start).replace(/^00:/, '') + ' ' + title).join('\n') + '\n';
}

module.exports = {transcribeVideo, mp3SubtitleCues, chapterTimeline, chapterMetadata, youtubeChapters, srt};

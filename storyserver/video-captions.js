const fs = require('fs/promises');
const path = require('path');
const {runTool} = require('./media');

async function transcribeVideo(python, files, language, dir, timeout) {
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

function correctedWords(words, text) {
    const source = (text || '').match(/\S+/gu) || [];
    const normalize = value => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
    const keys = source.map(normalize);
    const spoken = words.map(word => normalize(word.text));
    let cursor = 0;
    return words.map((word, i) => {
        const key = spoken[i];
        if (!key) return word.text;
        // Restore source spelling/case/punctuation only when a nearby phrase
        // matches. Preserve the transcript when the recorded words differ.
        for (let j = cursor; j < Math.min(cursor + 16, keys.length); j++) {
            if (key !== keys[j]) continue;
            if (j === cursor || (spoken[i + 1] && spoken[i + 1] === keys[j + 1])) {
                cursor = j + 1;
                const clean = source[j].replace(/^[*_~`]+|[*_~`]+$/g, '');
                return word.text.match(/^\s*/u)[0] + clean;
            }
        }
        return word.text;
    });
}

function subtitleCues(tracks, timeline) {
    const cues = [];
    for (const [i, section] of timeline.entries()) {
        // faster-whisper includes the rendered leading pause in its clock.
        const words = tracks[i].filter(word => typeof word.text === 'string' && word.text.trim() &&
            Number.isFinite(word.start) && Number.isFinite(word.end));
        const corrections = correctedWords(words, section.text);
        const duration = section.end - section.start;
        let current;
        for (const [j, word] of words.entries()) {
            const start = section.start + Math.max(0, Math.round(word.start));
            const end = section.start + Math.min(duration, Math.round(word.end));
            const fragment = corrections[j].replace(/\s+/gu, ' ');
            if (start >= end) continue;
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
            // Some recognized words overlap. Keep successive captions disjoint.
            const previous = cues.at(-1);
            const cueStart = Math.max(start, previous?.end || 0);
            if (cueStart >= end) continue;
            current = {start: cueStart, end, lines: [fragment.trimStart()]};
            cues.push(current);
        }
    }
    return cues;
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
        lines.map(line => line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')).join('\n') + '\n'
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

module.exports = {transcribeVideo, chapterTimeline, chapterMetadata, youtubeChapters, srt};

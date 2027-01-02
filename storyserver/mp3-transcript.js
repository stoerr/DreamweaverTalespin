const fs = require('fs');
const {Readable} = require('stream');
const {pipeline} = require('stream/promises');

const LANGUAGE_CODES = {
    ar: 'ara', cs: 'ces', da: 'dan', de: 'deu', el: 'ell', en: 'eng', es: 'spa', fi: 'fin',
    fr: 'fra', he: 'heb', hi: 'hin', hu: 'hun', id: 'ind', it: 'ita', ja: 'jpn', ko: 'kor',
    nl: 'nld', no: 'nor', pl: 'pol', pt: 'por', ro: 'ron', ru: 'rus', sv: 'swe', th: 'tha',
    tr: 'tur', uk: 'ukr', vi: 'vie', zh: 'zho'
};

function utf16(text, terminated = false) {
    // ID3v2.3 text encoding 1 is UTF-16 with a byte-order mark.
    return Buffer.from('\uFEFF' + text.replace(/\0/g, '\uFFFD') + (terminated ? '\0' : ''), 'utf16le');
}

function frame(name, parts) {
    const body = Buffer.concat(parts);
    const header = Buffer.alloc(10);
    header.write(name, 'ascii');
    header.writeUInt32BE(body.length, 4);
    return Buffer.concat([header, body]);
}

function transcriptFrames({text, language, cues = []}) {
    const code = String(language || '').toLowerCase().split(/[-_]/)[0];
    const prefix = Buffer.concat([Buffer.of(1), Buffer.from(LANGUAGE_CODES[code] ||
        (/^[a-z]{3}$/.test(code) ? code : 'und'), 'ascii')]);
    const description = utf16('Narration', true);
    const frames = [frame('USLT', [prefix, description, utf16(text)])];
    if (cues.length) {
        const timed = [];
        for (const {start, lines} of cues) {
            const timestamp = Buffer.alloc(4);
            timestamp.writeUInt32BE(start);
            timed.push(utf16(lines.map(line => line.trimEnd()).join('\n') + '\n', true), timestamp);
        }
        // SYLT uses absolute milliseconds and content type 2 for transcription.
        frames.push(frame('SYLT', [prefix, Buffer.of(2, 2), description, ...timed]));
    }
    return frames;
}

async function writeMp3Transcript(source, output, transcript) {
    // FFmpeg just wrote a v2.3 tag with no extended header or unsynchronization.
    const header = Buffer.alloc(10);
    const input = await fs.promises.open(source, 'r');
    let oldTag;
    try {
        const {bytesRead} = await input.read(header);
        if (bytesRead !== header.length || header.toString('ascii', 0, 3) !== 'ID3' ||
            header[3] !== 3 || header[5] !== 0 || header.subarray(6).some(byte => byte >= 128))
            throw new Error('Expected an ID3v2.3 header from FFmpeg');
        const size = header.subarray(6).reduce((total, byte) => total * 128 + byte, 0);
        if (size > (await input.stat()).size - header.length) throw new Error('Truncated ID3 tag');
        oldTag = Buffer.alloc(size);
        if ((await input.read(oldTag)).bytesRead !== size) throw new Error('Truncated ID3 tag');
    } finally {
        await input.close();
    }

    const frames = transcriptFrames(transcript);
    for (let offset = 0; offset + 10 <= oldTag.length && oldTag[offset] !== 0;) {
        const name = oldTag.toString('ascii', offset, offset + 4);
        const end = offset + 10 + oldTag.readUInt32BE(offset + 4);
        if (end > oldTag.length) throw new Error('Truncated ID3 frame');
        if (name !== 'USLT' && name !== 'SYLT') frames.push(oldTag.subarray(offset, end));
        offset = end;
    }
    const tag = Buffer.concat(frames);
    if (tag.length >= 2 ** 28) throw new Error('ID3 tag is too large');
    for (let i = 0; i < 4; i++) header[6 + i] = (tag.length >>> ((3 - i) * 7)) & 127;
    async function* contents() {
        yield header;
        yield tag;
        yield* fs.createReadStream(source, {start: header.length + oldTag.length});
    }
    await pipeline(Readable.from(contents()), fs.createWriteStream(output));
}

module.exports = {writeMp3Transcript};

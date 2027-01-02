// Offline MP3 integration: local FFmpeg only, never a listener or OpenAI request.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {promisify} = require('node:util');
const {execFile: execFileCallback, spawnSync} = require('node:child_process');
const execFile = promisify(execFileCallback);
const media = require('../storyserver/media');
const {SAMPLE_RATE} = require('../docs/realtime-speech');
const toolsAvailable = ['ffmpeg', 'ffprobe'].every(tool => spawnSync(tool, ['-version'], {stdio: 'ignore'}).status === 0);

test('MP3s embed artwork and ID3v2.3 transcripts without re-encoding existing audio', {skip: !toolsAvailable}, async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'weaver-mp3-tags-'));
    t.after(() => fs.rm(dir, {recursive: true, force: true}));
    const cover = path.join(dir, 'cover.jpg');
    const illustration = path.join(dir, 'chapter.jpg');
    for (const [file, color] of [[cover, 'red'], [illustration, 'blue']]) {
        await execFile('ffmpeg', ['-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=' + color + ':s=32x32',
            '-frames:v', '1', '-threads:v', '1', '-update', '1', file]);
    }
    const file = path.join(dir, '003.mp3');
    const config = {title: 'A Book', author: 'Dreamweaver Talespin', trackTitle: 'The Third Chapter'};
    await media.publishMp3(file, [Buffer.alloc(SAMPLE_RATE / 2)], 3, config, cover, illustration);
    const header = await fs.readFile(file);
    assert.equal(header.subarray(0, 3).toString(), 'ID3');
    assert.equal(header[3], 3); // ID3v2.3, for broad player compatibility.
    const probe = async target => JSON.parse((await execFile('ffprobe', [
        '-v', 'error', '-show_streams', '-show_format', '-of', 'json', target
    ])).stdout);
    const data = await probe(file);
    const pictures = data.streams.filter(stream => stream.codec_type === 'video');
    assert.equal(pictures.length, 2);
    assert.deepEqual(pictures.map(stream => stream.tags.title), ['Book cover', 'Chapter illustration']);
    assert.deepEqual(pictures.map(stream => stream.tags.comment), ['Cover (front)', 'Illustration']);
    assert.ok(pictures.every(stream => stream.disposition.attached_pic === 1));
    assert.equal(data.format.tags.title, config.trackTitle);
    assert.equal(data.format.tags.album, config.title);
    assert.equal(data.format.tags.artist, config.author);
    assert.equal(data.format.tags.track, '3');
    const audioHash = async () => (await execFile('ffmpeg', ['-nostdin', '-v', 'error', '-i', file,
        '-map', '0:a:0', '-c:a', 'copy', '-f', 'hash', '-hash', 'sha256', '-'])).stdout;
    const before = await audioHash();
    const chapterText = '„Ein Hörbuch.“\n\nFür alle.';
    const cues = [{start: 20, lines: ['„Ein Hörbuch.“']}, {start: 170, lines: ['Für alle.']}];
    const transcript = {text: chapterText, language: 'de-DE', getCues: async () => cues};
    // Upgrade an old MP3 without text and replace the old artwork at the same time.
    await media.retagMp3(file, 3, {...config, transcript}, cover, null);
    assert.equal(await audioHash(), before);
    const updated = await probe(file);
    assert.equal(updated.streams.filter(stream => stream.codec_type === 'video').length, 1);
    assert.ok(Object.entries(updated.format.tags).some(([tag, value]) => tag.startsWith('lyrics') && value === chapterText));
    const readFrames = async mp3 => {
        const data = await fs.readFile(mp3);
        const frames = [];
        for (let offset = 10; data[offset] > 0 && offset + 10 <= data.length;) {
            const name = data.toString('ascii', offset, offset + 4);
            const end = offset + 10 + data.readUInt32BE(offset + 4);
            frames.push({name, body: data.subarray(offset + 10, end)});
            offset = end;
        }
        return frames;
    };
    const timed = (await readFrames(file)).find(item => item.name === 'SYLT').body;
    assert.deepEqual(timed.subarray(0, 6), Buffer.of(1, 100, 101, 117, 2, 2)); // UTF-16, deu, ms, transcription.
    const decoded = [];
    let offset = 6 + Buffer.byteLength('\uFEFFNarration\0', 'utf16le');
    while (offset < timed.length) {
        let end = offset;
        while (timed.readUInt16LE(end) !== 0) end += 2;
        decoded.push({text: timed.toString('utf16le', offset + 2, end), start: timed.readUInt32BE(end + 2)});
        offset = end + 6;
    }
    assert.deepEqual(decoded, [{text: '„Ein Hörbuch.“\n', start: 20}, {text: 'Für alle.\n', start: 170}]);
    // Replacing the tags removes the previous transcript rather than accumulating copies.
    const revisedText = 'Ein anderer Text.';
    const revised = {text: revisedText, language: 'de', getCues: async () => [{start: 20, lines: [revisedText]}]};
    await media.retagMp3(file, 3, {...config, transcript: revised}, cover, illustration);
    assert.equal(await audioHash(), before);
    assert.deepEqual((await readFrames(file)).filter(item => /^(USLT|SYLT)$/.test(item.name)).map(item => item.name),
        ['USLT', 'SYLT']);
    const lyrics = Object.entries((await probe(file)).format.tags).filter(([tag]) => tag.startsWith('lyrics'));
    assert.deepEqual(lyrics.map(([, value]) => value), [revisedText]);
    const intro = path.join(dir, '000.mp3');
    const introText = 'A Book\n\nAn introduction.';
    await media.publishMp3(intro, [Buffer.alloc(SAMPLE_RATE / 2)], 0,
        {title: 'A Book', transcript: {text: introText, language: 'en'}}, cover);
    const introData = await probe(intro);
    assert.equal(introData.format.tags.track, '0');
    assert.equal(introData.format.tags.title, 'A Book - Introduction');
    assert.ok(Object.entries(introData.format.tags).some(([tag, value]) => tag.startsWith('lyrics') && value === introText));
});

test('intro MP3 reuses video narration, ZIP includes 000 first, and artwork updates do not synthesize speech', async t => {
    const storiesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'weaver-audio-'));
    t.after(() => fs.rm(storiesDir, {recursive: true, force: true}));
    const openai = require('../storyserver/openai');
    const encodes = [], retags = [], archives = [], speech = [], timings = [];
    const captions = require('../storyserver/video-captions');
    t.mock.method(captions, 'mp3SubtitleCues', async (python, file, text) => {
        timings.push({python, text});
        return [{start: 0, lines: [text]}];
    });
    t.mock.method(openai, 'textToSpeech', async text => { speech.push(text); return [Buffer.alloc(24)]; });
    t.mock.method(openai, 'generateImage', async () => { throw new Error('No image generation in this test'); });
    t.mock.method(media, 'publishMp3', async (file, parts, index, config, cover, illustration) => {
        encodes.push({index, cover, illustration, parts});
        await config.transcript?.getCues(file, path.dirname(file));
        await fs.writeFile(file, 'encoded-' + index + '-' + encodes.length);
    });
    t.mock.method(media, 'retagMp3', async (file, index, config, cover, illustration) => {
        retags.push({index, cover, illustration});
        await config.transcript?.getCues(file, path.dirname(file));
        await fs.writeFile(file, 'retagged-' + index + '-' + retags.length);
    });
    t.mock.method(media, 'runTool', async (tool, args) => {
        if (args.includes('-version') || args.includes('-v')) return;
        assert.equal(tool, 'zip');
        assert.equal(args[0], '-q');
        archives.push(args.slice(3));
        await fs.writeFile(args[2], 'archive-' + archives.length);
    });
    // Capture mocked dependencies before loading the request handler.
    const {importStoryFromExport, serveChapterAudio, serveZip, servePlaylist, serveFeed} = require('../storyserver/storygen');
    const config = {storiesDir, baseUrl: 'https://books.example/', subtitlePython: '/fixture/python'};
    const slug = 'audio-book';
    await importStoryFromExport(slug, {version: 1, storyState: {
        storyTitle: 'A Book', storySubtitle: 'A Subtitle', storyDescription: 'A short description.',
        outline: [{title: 'Chapter One', chapterText: 'Existing chapter.'}]
    }}, config);
    const dir = path.join(storiesDir, slug);
    const audioDir = path.join(dir, 'audio');
    await fs.mkdir(audioDir);
    await fs.writeFile(path.join(audioDir, '001.mp3'), 'existing speech');
    const cover = path.join(dir, 'cover.jpg');
    const illustration = path.join(dir, 'chapters', '001.jpg');
    await fs.writeFile(cover, 'book cover');
    await fs.writeFile(illustration, 'chapter illustration');
    // Seed exactly the reusable narration produced by the video introduction.
    const {bookIntro, introNarrationKey} = require('../storyserver/video');
    const outline = JSON.parse(await fs.readFile(path.join(dir, 'outline.json'), 'utf8'));
    const intro = bookIntro(outline, {}, slug);
    const raw = path.join(dir, '.video-intro.pcm');
    const pcm = Buffer.alloc(48);
    await fs.writeFile(raw, pcm);
    const {ino, mtimeNs, size} = await fs.stat(raw, {bigint: true});
    await fs.writeFile(path.join(dir, '.video-intro.json'), JSON.stringify({
        key: introNarrationKey(intro, {ttsModel: 'gpt-realtime-2.1-mini', voice: 'marin'}),
        version: ino + '-' + mtimeNs + '-' + size
    }));
    const head = await serveChapterAudio(slug, 0, config, 'HEAD');
    assert.equal(head.statusCode, 200);
    assert.equal(head.headers['Content-Length'], undefined);
    assert.equal(encodes.length, 0);
    const consume = async (response, expectedStatus = 200) => {
        assert.equal(response.statusCode, expectedStatus);
        const chunks = [];
        for await (const chunk of response.bodyStream) chunks.push(chunk);
        return Buffer.concat(chunks).toString();
    };
    // An old archive must be rebuilt to include the new introduction.
    await fs.writeFile(path.join(audioDir, slug + '.zip'), 'legacy archive');
    assert.equal(await consume(await serveZip(slug, config)), 'archive-1');
    assert.deepEqual(archives[0], ['000.mp3', '001.mp3', slug + '.m3u']);
    assert.equal(encodes.length, 1);
    assert.equal(encodes[0].index, 0);
    assert.deepEqual(encodes[0].parts, [pcm]);
    assert.equal(encodes[0].cover, cover);
    assert.equal(retags.length, 1);
    assert.deepEqual(retags[0], {index: 1, cover, illustration});
    assert.equal(timings[0].text, intro.text);
    assert.match(timings[1].text, /Existing chapter\./);
    assert.deepEqual(speech, []);
    assert.equal(await consume(await serveZip(slug, config)), 'archive-1');
    assert.equal(archives.length, 1);
    const playlist = (await servePlaylist(slug, config)).body;
    assert.deepEqual(playlist.split('\n').filter(line => line && !line.startsWith('#')), ['000.mp3', '001.mp3']);
    const relative = await fs.readFile(path.join(audioDir, slug + '.m3u'), 'utf8');
    assert.equal(playlist, relative);
    assert.equal((await servePlaylist(slug, {storiesDir})).body, relative);
    const feed = (await serveFeed(slug, config)).body;
    assert.ok(feed.indexOf('/000.mp3') < feed.indexOf('/001.mp3'));
    assert.match(feed, /audio-book-introduction/);
    assert.equal(await consume(await serveChapterAudio(slug, 0, config, 'GET', 'bytes=0-6'), 206), 'encoded');
    assert.equal(encodes.length, 1);
    // Replacing a picture remuxes only tags and refreshes the ZIP.
    await fs.writeFile(illustration, 'replacement chapter illustration');
    assert.equal((await serveChapterAudio(slug, 1, config, 'HEAD')).statusCode, 200);
    assert.equal(retags.length, 1);
    assert.equal(await consume(await serveZip(slug, config)), 'archive-2');
    assert.equal(retags.length, 2);
    assert.equal(encodes.length, 1);
    assert.equal(timings.length, 2, 'artwork updates reuse MP3 timing');
    // Metadata changes regenerate only the introduction using the new shared narration.
    outline.description = 'Updated short description.';
    await fs.writeFile(path.join(dir, 'outline.json'), JSON.stringify(outline));
    await consume(await serveChapterAudio(slug, 0, config, 'GET', 'bytes=0-6'), 206);
    assert.equal(speech.length, 1);
    assert.ok(speech[0].includes('Updated short description.'));
    assert.equal(encodes.length, 2);

    // Keep the text actually sent to speech synthesis with a new recording.
    await fs.rm(path.join(audioDir, '001.mp3'));
    await consume(await serveChapterAudio(slug, 1, config, 'GET', 'bytes=0-6'), 206);
    const tagCache = path.join(audioDir, '.001-artwork.json');
    const recording = JSON.parse(await fs.readFile(tagCache, 'utf8'));
    assert.equal(recording.narrationText, speech[1]);
    assert.match(recording.narrationText, /Existing chapter\./);
    await fs.writeFile(path.join(dir, 'chapters', '001.md'), 'Later manuscript edit.');
    await fs.writeFile(illustration, 'a newer chapter illustration');
    await consume(await serveChapterAudio(slug, 1, config, 'GET', 'bytes=0-6'), 206);
    const retagged = JSON.parse(await fs.readFile(tagCache, 'utf8'));
    assert.notEqual(retagged.version, recording.version);
    assert.equal(retagged.narrationText, recording.narrationText);
    assert.equal(speech.length, 2);

    // Migrate a legacy 000.mp3 whose manifest and reusable PCM are missing.
    await fs.rm(path.join(audioDir, '.000-artwork.json'));
    await fs.rm(raw);
    await consume(await serveChapterAudio(slug, 0, config, 'GET', 'bytes=0-6'), 206);
    assert.equal(encodes.length, 3);
    assert.equal(speech.length, 2);
    assert.equal(retags.at(-1).index, 0);
    assert.ok(timings.at(-1).text.includes('Updated short description.'));
});

// Offline regression tests. No listener, OpenAI key or generated audio required.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {Writable} = require('node:stream');
const {finished} = require('node:stream/promises');
const {handleRequest} = require('../storyserver/mapper');
const {playlist, shortenSilences} = require('../storyserver/media');
const {SAMPLE_RATE} = require('../docs/realtime-speech');
const {VIDEO_FORMAT_VERSION, bookIntro, introNarrationKey,
    titleCardPrompt, titleCardCacheKey, videoEncoderArgs, chapterVideoArgs, concatVideoArgs} = require('../storyserver/video');
const {importStoryFromExport} = require('../storyserver/storygen');
const normalize = require('../docs/chapter-body');

const title = 'The Secret Revealed';
const description = 'Where nature unveils its hidden truth.';
const verse = 'In the sunlit glade,  \nGolden streams of light cascade,\n\n### Part two';
const header = '# ' + title + '\n\n' + description + '\n\n';
const chapterText = header + header + '### ' + title + '\n\n' + verse;

test('only matching leading metadata is stripped', () => {
    assert.equal(normalize(chapterText, title, description), verse);
    assert.equal(normalize(verse + '\n\n# ' + title, title, description), verse + '\n\n# ' + title);
    assert.equal(normalize('## Other\n\n' + verse, title, description), '## Other\n\n' + verse);
});

async function request(config, url, method = 'GET', range) {
    const chunks = [];
    const res = new Writable({write(chunk, encoding, done) { chunks.push(chunk); done(); }});
    const headers = {};
    res.setHeader = (key, value) => { headers[key] = value; };
    const completion = finished(res);
    await handleRequest({method, url, headers: {range}}, res, config);
    await completion;
    return {status: res.statusCode, headers, body: Buffer.concat(chunks).toString()};
}

test('atomic imports, normalized Markdown and canonical media links', async t => {
    const storiesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'weaver-media-'));
    t.after(() => fs.rm(storiesDir, {recursive: true, force: true}));
    const config = {storiesDir, baseUrl: 'https://books.example/'};
    const payload = {version: 1, settings: {openaiTTSModel: 'gpt-realtime-2.1', openaiVoice: 'cedar'},
        storyState: {outline: [{title, description, chapterText}]}};
    const upload = () => importStoryFromExport('secret', payload, config);
    const results = await Promise.all([upload(), upload()]);
    assert.deepEqual(results.map(r => r.statusCode).sort(), [201, 409]);
    assert.deepEqual(await fs.readdir(storiesDir), ['secret']);
    const dir = path.join(storiesDir, 'secret');
    const importedConfig = JSON.parse(await fs.readFile(path.join(dir, 'config.json'), 'utf8'));
    assert.equal(importedConfig.ttsModel, 'gpt-realtime-2.1');
    assert.equal(importedConfig.voice, 'cedar');
    const chapter = path.join(dir, 'chapters', '001.md');
    assert.equal(await fs.readFile(chapter, 'utf8'), header + verse + '\n');
    await fs.writeFile(chapter, chapterText);
    const get = (suffix, ...args) => request(config, '/stories/secret/' + suffix, ...args);
    assert.equal((await get('chapters/001.md')).body, header + verse + '\n');
    assert.equal(await fs.readFile(chapter, 'utf8'), chapterText);
    const link = 'https://books.example/stories/secret/audio/001.mp3';
    const m3u = await get('audio/secret.m3u');
    assert.equal(m3u.status, 200);
    assert.deepEqual(m3u.body.split('\n').filter(line => line && !line.startsWith('#')), ['000.mp3', '001.mp3']);
    assert.ok(playlist({chapters: [{title}]}).endsWith('\n001.mp3\n'));
    assert.equal((await get('chapters/001.mp3')).status, 404);
    const introHead = await get('audio/000.mp3', 'HEAD');
    assert.equal(introHead.status, 200);
    assert.equal(introHead.headers['Content-Length'], undefined);
    await assert.rejects(fs.stat(path.join(dir, 'audio', '000.mp3')), {code: 'ENOENT'});
    assert.equal((await get('chapters/0.md')).status, 404);
    assert.ok((await get('feed.rss')).body.includes('length="0"'));
    // The byte-range fixture represents a legacy recording with no source text.
    // A real MP3 with a script is upgraded in the FFmpeg integration test.
    await fs.rm(chapter);
    await fs.mkdir(path.join(dir, 'audio'));
    await fs.writeFile(path.join(dir, 'audio', '001.mp3'), 'abcdef');
    assert.ok((await get('feed.rss')).body.includes('url="' + link + '" length="6"'));
    const head = await get('audio/001.mp3', 'HEAD');
    assert.equal(head.headers['Content-Length'], 6);
    assert.equal(head.body, '');
    const part = await get('audio/001.mp3', 'GET', 'bytes=1-3');
    assert.equal(part.status, 206);
    assert.equal(part.headers['Content-Range'], 'bytes 1-3/6');
    assert.equal(part.body, 'bcd');
    assert.equal((await get('audio/001.mp3', 'GET', 'bytes=-2')).body, 'ef');
    assert.equal((await get('audio/001.mp3', 'GET', 'bytes=4-')).body, 'ef');
    assert.equal((await get('audio/001.mp3', 'GET', 'bytes=6-')).status, 416);
    assert.equal((await get('audio/001.mp3')).body, 'abcdef');
});

test('video downloads are lazy, cache-aware and support byte ranges without admin authorization', async t => {
    const storiesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'weaver-video-'));
    t.after(() => fs.rm(storiesDir, {recursive: true, force: true}));
    const config = {storiesDir, baseUrl: 'https://books.example/'};
    const payload = {version: 1, storyState: {storyTitle: 'The Book', storySubtitle: 'A Mystery',
        storyDescription: 'A short description.', outline: [{title, description, chapterText}]}};
    assert.equal((await importStoryFromExport('video-story', payload, config)).statusCode, 201);
    const dir = path.join(storiesDir, 'video-story');
    const req = (suffix, ...args) => request(config, '/stories/video-story/' + suffix, ...args);
    assert.equal((await req('video-generation')).status, 404);
    const missing = await req('video-story.mp4');
    assert.equal(missing.status, 409);
    assert.match(missing.body, /illustrations for chapters 1 first/);
    const image = path.join(dir, 'chapters', '001.jpg');
    const audio = path.join(dir, 'audio', '001.mp3');
    await fs.writeFile(image, 'fixture-image');
    const ungenerated = await req('video-story.mp4', 'HEAD');
    assert.equal(ungenerated.status, 200);
    assert.equal(ungenerated.headers['Content-Type'], 'video/mp4');
    assert.equal(ungenerated.headers['Content-Length'], undefined);
    assert.equal(ungenerated.body, '');
    await assert.rejects(fs.stat(audio), {code: 'ENOENT'});
    await fs.mkdir(path.dirname(audio));
    await fs.writeFile(audio, 'fixture-audio');
    const cover = path.join(dir, 'cover.jpg');
    await fs.writeFile(cover, 'fixture-cover');
    const outline = JSON.parse(await fs.readFile(path.join(dir, 'outline.json'), 'utf8'));
    const storyConfig = JSON.parse(await fs.readFile(path.join(dir, 'config.json'), 'utf8'));
    const version = async file => {
        const {ino, mtimeNs, size} = await fs.stat(file, {bigint: true});
        return ino + '-' + mtimeNs + '-' + size;
    };
    await fs.writeFile(path.join(dir, 'video-story.mp4'), 'abcdef');
    await fs.writeFile(path.join(dir, 'video-story-kapitel.txt'), '00:00 Introduction\n');
    await fs.writeFile(path.join(dir, '.video-sources.json'), JSON.stringify({
        format: VIDEO_FORMAT_VERSION,
        outline: await version(path.join(dir, 'outline.json')),
        cover: await version(cover),
        intro: introNarrationKey(bookIntro(outline, storyConfig, 'video-story'), storyConfig),
        introAudio: null,
        subtitles: '',
        language: outline.language || storyConfig.language || null,
        sources: [[await version(image), await version(audio), null]]
    }));
    const videoCache = path.join(dir, '.video-sources.json');
    const currentSignature = await fs.readFile(videoCache, 'utf8');
    const oldSignature = JSON.parse(currentSignature);
    oldSignature.format = 2; // The former FFmpeg title-card format.
    await fs.writeFile(videoCache, JSON.stringify(oldSignature));
    const legacy = await req('video-story.mp4', 'HEAD');
    assert.equal(legacy.headers['Content-Length'], undefined);
    await fs.writeFile(videoCache, currentSignature);
    const head = await req('video-story.mp4', 'HEAD');
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    assert.equal(head.headers['Content-Type'], 'video/mp4');
    assert.equal(head.headers['Content-Disposition'], 'inline; filename="video-story.mp4"');
    assert.equal(head.headers['Content-Length'], 6);
    const full = await req('video-story.mp4');
    assert.equal(full.status, 200);
    assert.equal(full.body, 'abcdef');
    const chapters = await req('video-story-kapitel.txt');
    assert.equal(chapters.headers['Content-Disposition'], 'attachment; filename="video-story-kapitel.txt"');
    assert.equal(chapters.body, '00:00 Introduction\n');
    assert.equal((await req('video-story.srt')).status, 404);
    const subtitlePath = '/stories/video-story/video-story.srt';
    const captionConfig = {...config, subtitleVenv: '.venv'};
    const subtitleHead = await request(captionConfig, subtitlePath, 'HEAD');
    assert.equal(subtitleHead.status, 200);
    assert.equal(subtitleHead.headers['Content-Length'], undefined);
    const captionSignature = JSON.parse(currentSignature);
    captionSignature.subtitles = path.resolve(__dirname, '..', '.venv', 'bin', 'python');
    captionSignature.sources[0][2] = await version(path.join(dir, 'chapters', '001.md'));
    const captionText = '1\n00:00:00,000 --> 00:00:01,000\nIntroduction\n';
    await fs.writeFile(path.join(dir, 'video-story.srt'), captionText);
    await fs.writeFile(videoCache, JSON.stringify(captionSignature));
    const subtitles = await request(captionConfig, subtitlePath);
    assert.equal(subtitles.headers['Content-Disposition'], 'attachment; filename="video-story.srt"');
    assert.equal(subtitles.body, captionText);
    await fs.writeFile(videoCache, currentSignature);
    const part = await req('video-story.mp4', 'GET', 'bytes=1-3');
    assert.equal(part.status, 206);
    assert.equal(part.body, 'bcd');
    await fs.writeFile(cover, 'replacement-cover');
    const staleCover = await req('video-story.mp4', 'HEAD');
    assert.equal(staleCover.status, 200);
    assert.equal(staleCover.headers['Content-Length'], undefined);
    // Restore the cache signature for the replacement cover, then test the chapter image.
    const cache = path.join(dir, '.video-sources.json');
    const signature = JSON.parse(await fs.readFile(cache, 'utf8'));
    signature.cover = await version(cover);
    await fs.writeFile(cache, JSON.stringify(signature));
    await fs.writeFile(image, 'replacement-illustration');
    const stale = await req('video-story.mp4', 'HEAD');
    assert.equal(stale.status, 200);
    assert.equal(stale.headers['Content-Length'], undefined);
    assert.equal(stale.body, '');
});

test('video encoder uses chapter image instead of attached MP3 cover and concatenates without re-encoding', () => {
    const args = chapterVideoArgs('chapter.jpg', 'chapter.mp3', 'chapter.mp4');
    assert.deepEqual(args.flatMap((arg, i) => arg === '-map' ? [args[i + 1]] : []), ['0:v:0', '1:a:0']);
    assert.match(args[args.indexOf('-vf') + 1], /scale=1280:720:force_original_aspect_ratio=decrease/);
    assert.match(args[args.indexOf('-vf') + 1], /pad=1280:720/);
    assert.ok(args.includes('-shortest'));
    assert.equal(args[args.indexOf('-c:v') + 1], 'libx264');
    assert.equal(args[args.indexOf('-c:a') + 1], 'aac');
    assert.equal(args[args.indexOf('-af') + 1], 'adelay=2000:all=1');
    const intro = chapterVideoArgs('title-card.jpg', 'intro.pcm', 'intro.mp4', {intro: true});
    assert.ok(!intro.includes('-af'));
    assert.equal(intro[intro.indexOf('-f') + 1], 's16le');
    assert.equal(intro[intro.indexOf('-ar') + 1], '24000');
    const concat = concatVideoArgs('whole.mp4', 'Story');
    assert.equal(concat[concat.indexOf('-c') + 1], 'copy');
    assert.ok(concat.includes('+faststart'));
});


test('video introduction uses book metadata and speech settings', () => {
    const config = {title: 'Fallback', ttsModel: 'gpt-realtime-2.1-mini', voice: 'marin'};
    const intro = bookIntro({title: "A: 100% Story", subtitle: "The 'other' book", description: 'Short description.'}, config, 'slug');
    assert.equal(intro.text, "A: 100% Story\n\nThe 'other' book\n\nShort description.");
    assert.equal(bookIntro({}, config, 'slug').text, 'Fallback');
    assert.notEqual(introNarrationKey(intro, config), introNarrationKey(intro, {...config, voice: 'cedar'}));
    assert.notEqual(introNarrationKey(intro, config), introNarrationKey({...intro, text: intro.text + ' Changed.'}, config));
});


test('video encoding requires no drawtext and uses an OpenAI-edited title card', () => {
    const preflight = videoEncoderArgs();
    assert.ok(!preflight.join(' ').includes('drawtext'));
    assert.equal(preflight[preflight.indexOf('-c:v') + 1], 'libx264');
    assert.equal(preflight[preflight.indexOf('-c:a') + 1], 'aac');
    const config = {imageModel: 'gpt-image-2.5-flare', imageQuality: 'low'};
    const intro = {title: 'Die zwölf Nächte', subtitle: 'Eine Geschichte', text: 'Not printed on the card'};
    assert.ok(titleCardPrompt(intro).endsWith(JSON.stringify({title: intro.title, subtitle: intro.subtitle})));
    assert.ok(!titleCardPrompt(intro).includes(intro.text));
    assert.ok(!titleCardPrompt({...intro, subtitle: ''}).includes('"subtitle"'));
    const key = titleCardCacheKey(intro, 'cover-v1', config);
    assert.equal(key, titleCardCacheKey({...intro, text: 'Changed description'}, 'cover-v1', config));
    assert.notEqual(key, titleCardCacheKey(intro, 'cover-v2', config));
    assert.notEqual(key, titleCardCacheKey({...intro, title: 'New title'}, 'cover-v1', config));
    assert.notEqual(key, titleCardCacheKey(intro, 'cover-v1', {...config, imageQuality: 'medium'}));
    assert.ok(!chapterVideoArgs('edited-title-card.jpg', 'intro.pcm', 'intro.mp4', {intro: true}).join(' ').includes('drawtext'));
});


test('only the story list serves the current modified cover; missing or stale title cards use the original', async t => {
    const storiesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'weaver-list-cover-'));
    t.after(() => fs.rm(storiesDir, {recursive: true, force: true}));
    const config = {storiesDir, baseUrl: 'https://books.example/'};
    const payload = {version: 1, storyState: {storyTitle: 'The Book', storySubtitle: 'A Mystery',
        outline: [{title, description, chapterText}]}};
    assert.equal((await importStoryFromExport('cover-story', payload, config)).statusCode, 201);
    const dir = path.join(storiesDir, 'cover-story');
    const req = (suffix, ...args) => request(config, '/stories/cover-story/' + suffix, ...args);
    assert.equal((await req('list-cover.jpg')).status, 404);
    const cover = path.join(dir, 'cover.jpg');
    await fs.writeFile(cover, 'original');
    assert.equal((await req('list-cover.jpg')).body, 'original');
    const version = async file => {
        const {ino, mtimeNs, size} = await fs.stat(file, {bigint: true});
        return ino + '-' + mtimeNs + '-' + size;
    };
    const outline = JSON.parse(await fs.readFile(path.join(dir, 'outline.json'), 'utf8'));
    const raw = JSON.parse(await fs.readFile(path.join(dir, 'config.json'), 'utf8'));
    const settings = {...raw, imageModel: 'gpt-image-2.5-flare', imageQuality: 'low'};
    const card = path.join(dir, '.video-title-card.jpg');
    await fs.writeFile(card, 'with-title');
    const key = titleCardCacheKey(bookIntro(outline, settings, 'cover-story'), await version(cover), settings);
    await fs.writeFile(path.join(dir, '.video-title-card.json'), JSON.stringify({key, version: await version(card)}));
    const list = await request(config, '/storyindex.html');
    assert.match(list.body, /\/stories\/cover-story\/list-cover\.jpg/);
    assert.equal((await req('list-cover.jpg')).body, 'with-title');
    const head = await req('list-cover.jpg', 'HEAD');
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    assert.equal((await req('cover.jpg')).body, 'original');
    await fs.writeFile(cover, 'new original cover');
    assert.equal((await req('list-cover.jpg')).body, 'new original cover');
    assert.equal((await req('cover.jpg')).body, 'new original cover');
});


function samples(seconds, amplitude, alternating = false) {
    const pcm = Buffer.alloc(Math.round(seconds * SAMPLE_RATE) * 2);
    for (let i = 0; i < pcm.length; i += 2)
        pcm.writeInt16LE(alternating && i % 4 === 2 ? -amplitude : amplitude, i);
    return pcm;
}

test('PCM silence shortening caps pauses spanning segment boundaries, preserves speech and logs original offsets', () => {
    const before = samples(0.25, 3000, true);
    const after = samples(0.5, -3000, true);
    const left = Buffer.concat([before, samples(2, 0)]);
    const right = Buffer.concat([samples(3, -40), after]);
    const changes = [];
    const shortened = shortenSilences(Buffer.concat([left, right]), event => changes.push(event));
    assert.deepEqual(shortened, Buffer.concat([before, samples(1, 0), samples(1, -40), after]));
    assert.deepEqual(changes, [{startSeconds: 0.25, originalSeconds: 5, removedSeconds: 3}]);
});

test('PCM silence shortening preserves pauses up to two seconds and other audible samples', () => {
    const input = Buffer.concat([samples(2, 0), samples(3, 1700, true), samples(1.5, 0), samples(0.1, -32767, true)]);
    const out = shortenSilences(input, () => assert.fail('Unexpected trim'));
    assert.equal(out, input);
    assert.throws(() => shortenSilences(Buffer.of(0)), /16-bit PCM/);
});

test('PCM silence shortening handles leading and trailing pauses with original timeline offsets', () => {
    const speech = samples(0.5, -5000, true);
    const input = Buffer.concat([samples(3, 0), speech, samples(4, 0)]);
    const changes = [];
    const out = shortenSilences(input, event => changes.push(event));
    assert.deepEqual(out, Buffer.concat([samples(2, 0), speech, samples(2, 0)]));
    assert.deepEqual(changes, [
        {startSeconds: 0, originalSeconds: 3, removedSeconds: 1},
        {startSeconds: 3.5, originalSeconds: 4, removedSeconds: 2}
    ]);
});


test('moving-average silence detection shortens a 30-second DC-offset break that absolute volume misses', () => {
    const input = samples(30, 6000);
    // Ripple below 5% full scale around an offset above 5% full scale.
    for (let i = 0; i < input.length; i += 2) input.writeInt16LE(6000 + (i % 4 ? -1200 : 1200), i);
    const changes = [];
    const output = shortenSilences(input, event => changes.push(event));
    assert.deepEqual(output, Buffer.concat([input.subarray(0, 2 * SAMPLE_RATE), input.subarray(-2 * SAMPLE_RATE)]));
    assert.deepEqual(changes, [{startSeconds: 0, originalSeconds: 30, removedSeconds: 28}]);
});

test('moving-average silence detection preserves a sample above the 0.05 deviation threshold', () => {
    const input = samples(5, 0);
    const offset = Math.floor(2.5 * SAMPLE_RATE) * 2;
    input.writeInt16LE(1700, offset);
    const changes = [];
    const result = shortenSilences(input, event => changes.push(event));
    // The single excursion separates the two breaks and is preserved.
    assert.equal(result.length / 2, 4 * SAMPLE_RATE + 1);
    assert.equal(result.readInt16LE(4 * SAMPLE_RATE), 1700);
    assert.equal(changes.length, 2);
});

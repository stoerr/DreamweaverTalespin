// Offline regression tests. No listener, OpenAI key or generated audio required.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {Writable} = require('node:stream');
const {finished} = require('node:stream/promises');
const {handleRequest} = require('../storyserver/mapper');
const {playlist} = require('../storyserver/media');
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
    assert.ok((await get('audio/secret.m3u')).body.includes(link));
    assert.ok(playlist({chapters: [{title}]}).endsWith('\n001.mp3\n'));
    assert.equal((await get('chapters/001.mp3')).status, 404);
    assert.equal((await get('audio/000.mp3')).status, 404);
    assert.equal((await get('chapters/0.md')).status, 404);
    assert.ok((await get('feed.rss')).body.includes('length="0"'));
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

// Offline: verify lazy title-card generation without any real OpenAI or FFmpeg calls.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {setTimeout: delay} = require('node:timers/promises');

test('story page replaces legacy title cards using OpenAI even when FFmpeg supports text', {timeout: 5000}, async t => {
    const storiesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'weaver-title-card-'));
    t.after(() => fs.rm(storiesDir, {recursive: true, force: true}));
    const config = {storiesDir};
    const original = Buffer.from('original illustration');
    const edited = Buffer.from('edited illustration with title');
    let begin, finish;
    const began = new Promise(resolve => { begin = resolve; });
    const waiting = new Promise(resolve => { finish = resolve; });
    t.after(finish);
    let requests = 0;
    const media = require('../storyserver/media');
    const openai = require('../storyserver/openai');
    let captionChecks = 0;
    t.mock.method(media, 'canRenderImageCaption', async () => { captionChecks++; return true; });
    t.mock.method(media, 'runTool', async () => { throw new Error('Title cards must not use FFmpeg'); });
    t.mock.method(openai, 'generateImage', async (prompt, options) => {
        requests++;
        assert.ok(prompt.includes('"title":"Book title"'));
        assert.ok(prompt.includes('"subtitle":"Book subtitle"'));
        assert.deepEqual(options.references, [original]);
        assert.equal(options.size, '1280x720');
        begin();
        await waiting;
        return edited;
    });
    // Import after mocking the destructured dependencies.
    const {importStoryFromExport, serveStoryIndex, serveListCover} = require('../storyserver/storygen');
    const slug = 'a-book';
    const result = await importStoryFromExport(slug, {version: 1, storyState: {
        storyTitle: 'Book title', storySubtitle: 'Book subtitle', outline: [{title: 'Chapter 1'}]
    }}, config);
    assert.equal(result.statusCode, 201);
    const dir = path.join(storiesDir, slug);
    await fs.writeFile(path.join(dir, 'cover.jpg'), original);
    // Legacy manifests did not distinguish local text from OpenAI edits.
    const {bookIntro, titleCardPrompt} = require('../storyserver/video');
    const outline = JSON.parse(await fs.readFile(path.join(dir, 'outline.json'), 'utf8'));
    const {ino, mtimeNs, size} = await fs.stat(path.join(dir, 'cover.jpg'), {bigint: true});
    const coverVersion = ino + '-' + mtimeNs + '-' + size;
    const oldKey = createHash('sha256').update(JSON.stringify([
        titleCardPrompt(bookIntro(outline, config, slug)), coverVersion,
        'gpt-image-2.5-flare', 'low', '1280x720'
    ])).digest('hex');
    const card = path.join(dir, '.video-title-card.jpg');
    await fs.writeFile(card, 'legacy FFmpeg title card');
    const cardStat = await fs.stat(card, {bigint: true});
    await fs.writeFile(path.join(dir, '.video-title-card.json'), JSON.stringify({
        key: oldKey, version: cardStat.ino + '-' + cardStat.mtimeNs + '-' + cardStat.size
    }));

    // Library access alone is read-only and does not trigger an image request.
    assert.deepEqual((await serveListCover(slug, config, 'GET')).body, original);
    assert.equal(requests, 0);
    const pages = await Promise.all([serveStoryIndex(slug, config), serveStoryIndex(slug, config)]);
    await began;
    for (const page of pages) {
        assert.match(page.body, /src="\/stories\/a-book\/cover\.jpg\?v=/);
        assert.ok(!page.body.includes('list-cover.jpg'));
    }
    assert.equal(requests, 1);
    // Serve the original while the image edit is still in progress.
    assert.deepEqual((await serveListCover(slug, config, 'GET')).body, original);
    finish();
    let cover;
    for (let i = 0; i < 100; i++) {
        cover = (await serveListCover(slug, config, 'GET')).body;
        if (cover.equals(edited)) break;
        await delay(20);
    }
    assert.deepEqual(cover, edited);
    assert.equal(captionChecks, 0);
    assert.deepEqual(await fs.readFile(path.join(dir, 'cover.jpg')), original);
    assert.equal(requests, 1);
});

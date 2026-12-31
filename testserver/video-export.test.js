// Exercise the real MP4/SRT mux with fixture timestamps and no model or HTTP calls.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {runTool} = require('../storyserver/media');
const captions = require('../storyserver/video-captions');
const toolsAvailable = ['ffmpeg', 'ffprobe'].every(tool => spawnSync(tool, ['-version'], {stdio: 'ignore'}).status === 0);

test('YouTube timestamps merge short intro and closing sections while MP4 keeps all chapters', () => {
    const timeline = captions.chapterTimeline([
        {title: 'Introduction', duration: 5_000_000},
        {title: 'One', duration: 20_000_000},
        {title: 'Two', duration: 30_000_000},
        {title: 'Three # = ; \\', duration: 20_000_000},
        {title: 'Epilogue', duration: 4_000_000}
    ]);
    assert.equal(captions.youtubeChapters(timeline), '00:00 Introduction / One\n00:25 Two\n00:55 Three # = ; \\ / Epilogue\n');
    assert.equal(captions.chapterMetadata(timeline).match(/\[CHAPTER\]/g).length, 5);
    assert.match(captions.youtubeChapters(timeline.slice(0, 2)), /timestamps are for reference/);
});

test('rendered MP4 carries chapters and the same captions as its SRT download', {skip: !toolsAvailable}, async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'weaver-video-export-'));
    t.after(() => fs.rm(dir, {recursive: true, force: true}));
    t.mock.method(captions, 'transcribeVideo', async (_python, files) => {
        assert.deepEqual(files, ['intro.mp4', 'chapter-0.mp4']);
        return [
            [{text: 'intro', start: 100, end: 500}],
            [{text: 'chapter', start: 2100, end: 2500}, {text: ' one', start: 2500, end: 2900}]
        ];
    });
    const {publishVideo} = require('../storyserver/video');
    const file = name => path.join(dir, name);
    await runTool('ffmpeg', ['-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=32x32',
        '-frames:v', '1', '-threads:v', '1', '-update', '1', 'cover.jpg'], dir);
    await fs.writeFile(file('intro.pcm'), Buffer.alloc(48000));
    await runTool('ffmpeg', ['-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono',
        '-t', '1', '-c:a', 'libmp3lame', 'audio.mp3'], dir);
    const title = 'Chapter #1; part=one';
    await publishVideo(file('book.mp4'), [{image: file('cover.jpg'), audio: file('audio.mp3'), title, text: 'Chapter One.'}], {
        title: 'Book', intro: {audio: file('intro.pcm'), titleCard: file('cover.jpg'), text: 'Intro.'},
        chaptersFile: file('book-kapitel.txt'), subtitlesFile: file('book.srt'), python: 'fixture',
        onProgress() {}, async beforePublish() {}
    });
    const mp4 = JSON.parse(await runTool('ffprobe', ['-v', 'error', '-show_chapters', '-show_streams', '-of', 'json', 'book.mp4'], dir));
    assert.deepEqual(mp4.chapters.map(chapter => chapter.tags.title), ['Introduction', title]);
    assert.ok(mp4.streams.some(stream => stream.codec_name === 'mov_text'));
    const chapterStartMs = Math.round(Number(mp4.chapters[1].start_time) * 1000);
    assert.ok(chapterStartMs >= 1000 && chapterStartMs < 1200);
    const srt = await fs.readFile(file('book.srt'), 'utf8');
    assert.match(srt, /00:00:00,100 --> 00:00:00,500\nIntro\./);
    assert.ok(srt.includes('00:00:03,' + String(chapterStartMs - 900).padStart(3, '0') + ' -->'));
    assert.match(srt, /Chapter One\./);
    const embedded = await runTool('ffmpeg', ['-nostdin', '-loglevel', 'error', '-i', 'book.mp4', '-map', '0:s:0', '-f', 'srt', '-'], dir);
    assert.equal(embedded.trim(), srt.trim());
    assert.match(await fs.readFile(file('book-kapitel.txt'), 'utf8'), /00:00 Introduction \/ Chapter #1/);
});

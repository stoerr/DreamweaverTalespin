const fs = require('fs');
const path = require('path');
const {createHash, randomBytes} = require('crypto');
const {callChatCompletions, textToSpeech, generateImage, normalizeSpeechModel, normalizeSpeechVoice, DEFAULT_TTS_MODEL, DEFAULT_VOICE} = require('./openai');
const {playlist, audioResponse, mediaResponse, runTool, canRenderImageCaption, publishImage, publishMp3, retagMp3} = require('./media');
const {VIDEO_FORMAT_VERSION, bookIntro, introNarrationKey, titleCardPrompt, titleCardCacheKey,
    checkVideoEncoder, publishVideo} = require('./video');
const {mp3SubtitleCues} = require('./video-captions');
const normalizeChapterBody = require('../docs/chapter-body');
const BookOutline = require('../docs/book-outline');
const STORY_OUTLINE_SCHEMA = require('../docs/schemas/story-outline.schema.json');

const DEFAULT_CHAT_MODEL = 'gpt-5.1';
const DEFAULT_TEMPERATURE = 1;
const DEFAULT_IMAGE_MODEL = 'gpt-image-2.5-flare';
const DEFAULT_IMAGE_QUALITY = 'low';
// Smallest exact 16:9 size accepted by GPT Image 2: both edges are multiples of 16,
// and the pixel count must be at least 655,360.
const DEFAULT_IMAGE_SIZE = '1280x720';
const MAX_IMAGE_REFERENCES = 16;
const STORIES_DIR = path.resolve(process.cwd(), 'stories');

const OUTLINE_PROMPT_FALLBACK = 'You create book outlines in two stages. Follow the instructions for the current stage and return its fields in JSON.\n\nYou will specialize in creating and narrating good night stories in the style of the users favorite authors in immersive\nnarration style. If the user doesn\'t specify an author, it should use my favorite authors Terry Pratchett, Douglas\nAdams, William Gibson, T. Kingfisher, Stanislaw Lem, Jasper Fforde.\n\nEach part of the story should be rich with detailed backstories, vivid descriptions, engaging dialogues, and detailed\ncharacter interactions. Focus on creating immersive scenes that bring the narrative to life. Dive deep into the\nthoughts, emotions, and conversations of the characters, providing a window into their experiences. Set each scene with\nprecise environmental details, making the reader feel present in the moment. The story should unfold through a series of\nwell-developed episodes, each filled with its own mini-narrative that contributes to the overall journey. Tell the plot\nstep by step as it unfolds for the main characters.';

const CHAPTER_PROMPT_FALLBACK = 'You are an assistant that expands a chapter description into a full chapter. Keep it vivid and engaging.\n\nExpand the provided chapter title and short description into a coherent chapter, with sensory\ndetails, character actions, and dialogue where appropriate. Keep the tone consistent with the story idea and avoid\nintroducing unrelated subplots. Just output the text of the chapter.\n\nYou will specialize in creating and narrating good night stories in the style of the users favorite authors in immersive\nnarration style. If the user doesn\'t specify an author, it should use Terry Pratchett, Douglas Adams, William Gibson, T.\nKingfisher, Stanislaw Lem, Jasper Fforde.\n\nEach part of the story should be rich with detailed backstories, vivid descriptions, engaging dialogues, and detailed\ncharacter interactions. Focus on creating immersive scenes that bring the narrative to life. Dive deep into the\nthoughts, emotions, and conversations of the characters, providing a window into their experiences. Set each scene with\nprecise environmental details, making the reader feel present in the moment. The story should unfold through a series of\nwell-developed episodes, each filled with its own mini-narrative that contributes to the overall journey. Tell the plot\nstep by step as it unfolds for the main characters.';

function loadPrompt(filename, fallbackText) {
    const p = path.resolve(__dirname, '..', 'docs', 'prompts', filename);
    try {
        return fs.readFileSync(p, 'utf8');
    } catch (e) {
        return fallbackText;
    }
}

const DEFAULT_OUTLINE_PROMPT = loadPrompt('outline.md', OUTLINE_PROMPT_FALLBACK);
const DEFAULT_CHAPTER_PROMPT = loadPrompt('chapter.md', CHAPTER_PROMPT_FALLBACK);

function ts() {
    return new Date().toISOString().split('.')[0];
}

function logInfo(msg) {
    console.error(ts() + ' INFO ' + msg);
}

const loggedErrors = new WeakSet();
function logError(msg, err) {
    const error = err instanceof Error ? err : new Error(String(err));
    // The same failure can propagate through generation and the HTTP handler.
    if (loggedErrors.has(error)) return;
    loggedErrors.add(error);
    const details = [error.code, error.syscall].filter(Boolean).join(' ');
    console.error(ts() + ' ERROR ' + msg + (details ? ' [' + details + ']' : ''), error.stack || error);
    if (Array.isArray(error.errors)) {
        for (const cause of error.errors) console.error((cause && cause.stack) || cause);
    }
}

function getLanguageInstruction(languageCode) {
    if (!languageCode) return '';
    const map = {en: 'English', de: 'German', fr: 'French', es: 'Spanish'};
    const name = map[languageCode] || languageCode;
    return 'Respond in ' + name + ' (' + languageCode + ').';
}

const NAMED_CHARACTER_SHEET = /^character([0-9]{3,16})[A-Z][A-Za-z0-9]{0,123}\.jpg$/;
const MAX_IMAGE_CHANGES = 2000;

function characterSheetFilename(index, name) {
    const slug = name.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss')
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/[^\x00-\x7f]/gu, char => '-u' + char.codePointAt(0).toString(16) + '-')
        .replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 120).replace(/-$/, '');
    const label = (slug || 'unnamed').replace(/(^|-)([a-z0-9])/g, (_, separator, char) => char.toUpperCase());
    const namedLabel = /^[0-9]/.test(label) ? 'Name' + label : label;
    return 'character' + String(index).padStart(3, '0') + namedLabel + '.jpg';
}

function pathForStory(baseDir, slug) {
    const storyDir = path.join(baseDir, slug);
    const chaptersDir = path.join(storyDir, 'chapters');
    const legacyCharactersDir = path.join(storyDir, 'characters');
    const charactersDir = path.join(legacyCharactersDir, 'landscape');
    const audioDir = path.join(storyDir, 'audio');
    const epubDir = path.join(storyDir, 'epub');
    return {
        base: storyDir,
        config: path.join(storyDir, 'config.json'),
        outline: path.join(storyDir, 'outline.json'),
        cover: path.join(storyDir, 'cover.jpg'),
        chaptersDir: chaptersDir,
        charactersDir: charactersDir,
        audioDir: audioDir,
        epubDir: epubDir,
        chapterFile: function (index) {
            const name = String(index).padStart(3, '0') + '.md';
            return path.join(chaptersDir, name);
        },
        chapterImage: index => path.join(chaptersDir, String(index).padStart(3, '0') + '.jpg'),
        legacyCharacterSheet: index => path.join(legacyCharactersDir, String(index).padStart(3, '0') + '.jpg'),
        audioFile: function (index) {
            const name = String(index).padStart(3, '0') + '.mp3';
            return path.join(audioDir, name);
        },
        audioArtworkCache: index => path.join(audioDir, '.' + String(index).padStart(3, '0') + '-artwork.json'),
        zipFile: path.join(audioDir, slug + '.zip'),
        zipCache: path.join(audioDir, '.zip-sources.json'),
        playlistFile: path.join(audioDir, slug + '.m3u'),
        epubFile: path.join(storyDir, slug + '.epub'),
        epubArtworkCache: path.join(storyDir, '.epub-artwork.json'),
        videoFile: path.join(storyDir, slug + '.mp4'),
        videoChapters: path.join(storyDir, slug + '-kapitel.txt'),
        videoSubtitles: path.join(storyDir, slug + '.srt'),
        videoCache: path.join(storyDir, '.video-sources.json'),
        videoIntroAudio: path.join(storyDir, '.video-intro.pcm'),
        videoIntroCache: path.join(storyDir, '.video-intro.json'),
        videoTitleCard: path.join(storyDir, '.video-title-card.jpg'),
        videoTitleCardCache: path.join(storyDir, '.video-title-card.json')
    };
}

function fileExists(file) {
    return fs.promises.access(file, fs.constants.F_OK).then(function () { return true; }, function () { return false; });
}

async function readJsonFile(file) {
    const data = await fs.promises.readFile(file, 'utf8');
    return JSON.parse(data);
}

async function writeFileAtomic(target, content, encoding) {
    const tmp = target + '.tmp';
    await fs.promises.writeFile(tmp, content, encoding);
    await fs.promises.rename(tmp, target);
}

const jobs = new Map();
function generateOnce(key, generate) {
    if (!jobs.has(key)) {
        const job = Promise.resolve().then(generate).finally(() => jobs.delete(key));
        jobs.set(key, job);
    }
    return jobs.get(key);
}

function buildOutlineResponse(bodyText) {
    return {
        statusCode: 200,
        headers: {'Content-Type': 'application/json'},
        body: bodyText
    };
}

function buildMarkdownResponse(text) {
    return {
        statusCode: 200,
        headers: {'Content-Type': 'text/markdown; charset=utf-8'},
        body: text
    };
}

function buildZipResponse(stream) {
    return {
        statusCode: 200,
        headers: {'Content-Type': 'application/zip'},
        bodyStream: stream
    };
}

function buildEpubResponse(stream) {
    return {
        statusCode: 200,
        headers: {'Content-Type': 'application/epub+zip'},
        bodyStream: stream
    };
}

function buildFeedResponse(text) {
    return {
        statusCode: 200,
        headers: {'Content-Type': 'application/rss+xml'},
        body: text
    };
}

function buildHtmlResponse(text, nonce) {
    // These pages share an origin with the SPA, whose localStorage contains API keys.
    // In particular, rendered chapter Markdown must not be able to execute scripts.
    const scriptPolicy = nonce ? "'nonce-" + nonce + "'" : "'none'";
    return {
        statusCode: 200,
        headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': "script-src " + scriptPolicy + "; object-src 'none'; base-uri 'none'; frame-src 'none'; form-action 'none'"
        },
        body: text
    };
}

// Older versions wrote PNG bytes under the cover.jpg filename.
function isPng(buffer) {
    return buffer.length >= 8 && buffer.toString('hex', 0, 8) === '89504e470d0a1a0a';
}

function buildImageResponse(buffer) {
    return {
        statusCode: 200,
        headers: {'Content-Type': isPng(buffer) ? 'image/png' : 'image/jpeg'},
        body: buffer
    };
}

function buildPendingImage() {
    return {statusCode: 202, headers: {'Cache-Control': 'no-store', 'Retry-After': '2'}};
}

function buildImageGenerationResponse(version, pending) {
    const response = pending ? buildPendingImage() : {statusCode: 200, headers: {'Cache-Control': 'no-store'}};
    response.headers['Content-Type'] = 'application/json';
    response.body = JSON.stringify({version});
    return response;
}

function buildPlaylistResponse(text) {
    return {
        statusCode: 200,
        headers: {'Content-Type': 'audio/x-mpegurl'},
        body: text
    };
}

function buildMissing() {
    return {statusCode: 404, headers: {'Content-Type': 'text/plain'}, body: 'Not found'};
}

function buildConflict(msg) {
    return {statusCode: 409, headers: {'Content-Type': 'text/plain'}, body: msg || 'Conflict'};
}

function buildCreated(body) {
    return {statusCode: 201, headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body || {status: 'created'})};
}

function normalizeStoryConfig(raw, serverConfig) {
    const config = raw || {};
    return {
        title: config.title,
        author: config.author || serverConfig.author || 'Dreamweaver Talespin',
        // The helper runs in a temporary rendering directory. Resolve its
        // interpreter relative to the installed application before spawning it.
        subtitlePython: serverConfig.subtitleVenv
            ? path.resolve(__dirname, '..', serverConfig.subtitleVenv, 'bin', 'python')
            : serverConfig.subtitlePython || '',
        subtitle: config.subtitle,
        description: typeof config.description === 'string' ? config.description : '',
        storyDetails: typeof config.storyDetails === 'string' ? config.storyDetails : '',
        ...BookOutline.readConcept(config),
        language: config.language || config.lang || null,
        storyIdea: config.storyIdea || config.storyPrompt || config.prompt || '',
        model: config.model || config.chatModel || serverConfig.chatModel || DEFAULT_CHAT_MODEL,
        temperature: config.temperature !== undefined ? config.temperature : (serverConfig.temperature !== undefined ? serverConfig.temperature : DEFAULT_TEMPERATURE),
        outlinePrompt: config.outlinePrompt || serverConfig.outlinePrompt || DEFAULT_OUTLINE_PROMPT,
        chapterPrompt: config.chapterPrompt || serverConfig.chapterPrompt || DEFAULT_CHAPTER_PROMPT,
        ttsModel: normalizeSpeechModel(config.ttsModel || serverConfig.ttsModel || DEFAULT_TTS_MODEL),
        voice: normalizeSpeechVoice(config.voice || serverConfig.voice || DEFAULT_VOICE),
        imageModel: config.imageModel || serverConfig.imageModel || DEFAULT_IMAGE_MODEL,
        imageQuality: config.imageQuality || serverConfig.imageQuality || DEFAULT_IMAGE_QUALITY,
        imageSize: config.imageSize || serverConfig.imageSize || DEFAULT_IMAGE_SIZE,
        ttsInstructions: config.ttsInstructions || '',
        serviceTier: config.serviceTier || config.service_tier || serverConfig.serviceTier || null,
        maxTokens: config.maxTokens || config.max_completion_tokens || null
    };
}

async function generateOutline(storyConfig) {
    const options = {
        model: storyConfig.model,
        temperature: storyConfig.temperature,
        maxTokens: storyConfig.maxTokens,
        service_tier: storyConfig.serviceTier
    };
    const parsed = await BookOutline.generate({
        schema: STORY_OUTLINE_SCHEMA,
        storyPrompt: storyConfig.storyIdea,
        systemPrompt: storyConfig.outlinePrompt,
        languageInstruction: getLanguageInstruction(storyConfig.language),
        async complete(messages, responseFormat) {
            try {
                return await callChatCompletions(messages, {...options, response_format: responseFormat});
            } catch (error) {
                const {name, schema} = responseFormat.json_schema;
                logError('Structured ' + name + ' generation failed, retrying with prompt-specified JSON', error);
                const [system, user] = messages;
                const instruction = '\n\nReturn a JSON object matching this schema:\n' + JSON.stringify(schema);
                return callChatCompletions([{...system, content: system.content + instruction}, user], options);
            }
        }
    });
    parsed.language = storyConfig.language || null;
    parsed.storyIdea = storyConfig.storyIdea;
    parsed.model = storyConfig.model;
    parsed.outlinePrompt = storyConfig.outlinePrompt;
    parsed.chapterPrompt = storyConfig.chapterPrompt;
    parsed.generatedAt = new Date().toISOString();
    return parsed;
}

async function generateChapterText(index, outline, storyConfig) {
    const chapterInfo = outline.chapters[index - 1];
    const langInstr = getLanguageInstruction(storyConfig.language);
    const messages = [];

    messages.push({
        role: 'system',
        content: storyConfig.chapterPrompt + '\n\n' + langInstr +
            BookOutline.chapterContext({...BookOutline.readConcept(storyConfig), ...outline}, storyConfig.storyIdea)
    });

    const priorChapters = [];
    for (var i = 0; i < index - 1; i++) {
        const info = outline.chapters[i];
        const prior = {title: info.chaptertitle || info.title || 'Chapter ' + (i + 1), description: info.chaptershortdescription || info.description || ''};
        const chapterPath = pathForStory(storyConfig.storiesDir || STORIES_DIR, storyConfig.slug).chapterFile(i + 1);
        const exists = await fileExists(chapterPath);
        if (exists) {
            prior.chapterText = normalizeChapterBody(await fs.promises.readFile(chapterPath, 'utf8'), prior.title, prior.description);
        }
        priorChapters.push(prior);
    }

    for (var j = 0; j < priorChapters.length; j++) {
        const prev = priorChapters[j];
        messages.push({role: 'user', content: 'Chapter: ' + prev.title + '\nDescription: ' + prev.description});
        if (prev.chapterText) messages.push({role: 'assistant', content: prev.chapterText});
    }

    var userContent = 'Chapter: ' + (chapterInfo.chaptertitle || chapterInfo.title || ('Chapter ' + index)) + '\nDescription: ' + (chapterInfo.chaptershortdescription || chapterInfo.description || '');
    if (chapterInfo.chapterdetails) {
        userContent += '\nDetails: ' + chapterInfo.chapterdetails;
    }
    messages.push({role: 'user', content: userContent});

    const response = await callChatCompletions(messages, {
        model: storyConfig.model,
        temperature: storyConfig.temperature,
        maxTokens: storyConfig.maxTokens,
        service_tier: storyConfig.serviceTier
    });
    return normalizeChapterBody(response || '', chapterInfo.chaptertitle || chapterInfo.title, chapterInfo.chaptershortdescription);
}

function chapterMarkdown(title, body, shortDescription) {
    var header = '# ' + title;
    if (shortDescription) header += '\n\n' + shortDescription;
    return header + '\n\n' + normalizeChapterBody(body, title, shortDescription) + '\n';
}

async function readChapter(paths, index, outline, includeTitle = true) {
    const ch = outline.chapters[index - 1];
    const title = ch.chaptertitle || ch.title || ('Chapter ' + index);
    const description = ch.chaptershortdescription || ch.description || '';
    const raw = await fs.promises.readFile(paths.chapterFile(index), 'utf8');
    if (includeTitle) return chapterMarkdown(title, raw, description);
    return (description ? description + '\n\n' : '') + normalizeChapterBody(raw, title, description);
}

function markdownToXhtmlBody(markdown) {
    const lines = (markdown || '').replace(/\r\n/g, '\n').split('\n');
    const blocks = [];
    let para = [];
    function flushPara() {
        if (!para.length) return;
        blocks.push('<p>' + para.join('').trim() + '</p>');
        para = [];
    }
    for (var i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (!trimmed) {
            flushPara();
            continue;
        }
        const h1 = trimmed.match(/^#\s+(.+)$/);
        const h2 = trimmed.match(/^##\s+(.+)$/);
        if (h1) {
            flushPara();
            blocks.push('<h1>' + xmlEscape(h1[1].trim()) + '</h1>');
            continue;
        }
        if (h2) {
            flushPara();
            blocks.push('<h2>' + xmlEscape(h2[1].trim()) + '</h2>');
            continue;
        }
        para.push(xmlEscape(trimmed) + (/  $/.test(line) ? '<br/>' : ' '));
    }
    flushPara();
    return blocks.join('\n');
}

function xmlEscape(str) {
    return (str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function buildFeed(slug, outline, baseUrl, enclosureLengths) {
    const title = outline.title || ('Story ' + slug);
    const description = outline.description || outline.subtitle || outline.storyIdea || '';
    const base = (baseUrl || '').replace(/\/+$/, '');
    const feedLink = base + '/stories/' + slug + '/feed.rss';
    const tracks = [{chaptertitle: 'Introduction', chaptershortdescription: description}, ...outline.chapters];
    const items = tracks.map(function (chapter, idx) {
        const padded = String(idx).padStart(3, '0');
        const chTitle = chapter.chaptertitle || chapter.title || ('Chapter ' + idx);
        const desc = chapter.chaptershortdescription || chapter.chapterdetails || '';
        const mdLink = base + '/stories/' + slug + (idx ? '/chapters/' + idx + '.md' : '/index.html');
        const audioLink = base + '/stories/' + slug + '/audio/' + padded + '.mp3';
        const length = enclosureLengths && enclosureLengths[idx] ? enclosureLengths[idx] : 0;
        return [
            '  <item>',
            '    <title>' + xmlEscape(chTitle) + '</title>',
            '    <description>' + xmlEscape(desc) + '</description>',
            '    <link>' + xmlEscape(audioLink) + '</link>',
            '    <guid isPermaLink="false">' + xmlEscape(slug + (idx ? '-chapter-' + idx : '-introduction')) + '</guid>',
            '    <enclosure url="' + xmlEscape(audioLink) + '" length="' + String(length) + '" type="audio/mpeg" />',
            '    <comments>' + xmlEscape(mdLink) + '</comments>',
            '  </item>'
        ].join('\n');
    }).join('\n');

    return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
        '<channel>',
        '  <title>' + xmlEscape(title) + '</title>',
        '  <description>' + xmlEscape(description) + '</description>',
        '  <link>' + xmlEscape(feedLink) + '</link>',
        '  <atom:link href="' + xmlEscape(feedLink) + '" rel="self" type="application/rss+xml" />',
        '  <language>' + xmlEscape(outline.language || '') + '</language>',
        items,
        '</channel>',
        '</rss>',
        ''
    ].join('\n');
}

async function collectEnclosureLengths(outline, paths) {
    const lengths = [];
    if (!outline || !outline.chapters) return lengths;
    for (var i = 0; i <= outline.chapters.length; i++) {
        const audioPath = paths.audioFile(i);
        try {
            const stat = await fs.promises.stat(audioPath);
            lengths.push(stat.size);
        } catch (e) {
            lengths.push(0);
        }
    }
    return lengths;
}

async function loadStoryConfig(paths) {
    const exists = await fileExists(paths.config);
    if (!exists) return null;
    const raw = await readJsonFile(paths.config);
    return raw;
}

async function loadOutline(paths) {
    const exists = await fileExists(paths.outline);
    if (!exists) return null;
    const raw = await readJsonFile(paths.outline);
    return raw;
}

async function ensureDir(dir) {
    await fs.promises.mkdir(dir, {recursive: true});
}

async function ensureOutline(slug, paths, storyConfig) {
    return generateOnce('outline:' + slug, async () => {
        const hasOutline = await fileExists(paths.outline);
        if (hasOutline) {
            const content = await fs.promises.readFile(paths.outline, 'utf8');
            return {status: 'ready', outline: JSON.parse(content), content: content};
        }
        await ensureDir(paths.base);
        logInfo('Generating outline for story ' + slug);
        const generated = await generateOutline(storyConfig);
        const body = JSON.stringify(generated, null, 2);
        await writeFileAtomic(paths.outline, body, 'utf8');
        backgroundGenerateCover(slug, paths, storyConfig, generated);
        logInfo('Finished outline for story ' + slug);
        return {status: 'ready', outline: generated, content: body};
    });
}

async function ensureChapter(index, slug, paths, outline, storyConfig) {
    const file = paths.chapterFile(index);
    return generateOnce('chapter:' + slug + ':' + index, async () => {
        await ensureDir(paths.chaptersDir);
        if (await fileExists(file)) return {status: 'ready'};
        logInfo('Generating chapter ' + index + ' for story ' + slug);
        const text = await generateChapterText(index, outline, storyConfig);
        const title = outline.chapters[index - 1].chaptertitle || outline.chapters[index - 1].title || ('Chapter ' + index);
        const md = chapterMarkdown(title, text, outline.chapters[index - 1].chaptershortdescription);
        await writeFileAtomic(file, md, 'utf8');
        logInfo('Finished chapter ' + index + ' for story ' + slug);
        return {status: 'ready'};
    });
}

async function ensureChaptersThrough(n, slug, paths, outline, storyConfig) {
    for (let i = 1; i <= n; i++) await ensureChapter(i, slug, paths, outline, storyConfig);
}

async function audioArtwork(paths, index) {
    const coverVersion = await getImageVersion(paths.cover);
    const illustrationVersion = index ? await getImageVersion(paths.chapterImage(index)) : null;
    return {cover: coverVersion ? paths.cover : null,
        illustration: illustrationVersion ? paths.chapterImage(index) : null,
        versions: [coverVersion, illustrationVersion]};
}

async function readOptionalJson(file) {
    return readJsonFile(file).catch(error => {
        if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
        throw error;
    });
}

async function chapterNarrationText(paths, index, outline) {
    try {
        return (await readChapter(paths, index, outline)).replace(/^# /, '');
    } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
    }
}

function recordedIntroKey(recording) {
    if (recording?.introKey) return recording.introKey;
    try {
        return JSON.parse(recording?.narration || 'null')?.key;
    } catch {
        return null;
    }
}

async function ensureAudio(index, slug, paths, outline, config) {
    const file = paths.audioFile(index);
    return generateOnce('audio:' + paths.base + ':' + index, async () => {
        await ensureDir(paths.audioDir);
        const previous = await readOptionalJson(paths.audioArtworkCache(index));
        const existing = await getImageVersion(file);
        const recording = previous?.version === existing ? previous : null;
        const intro = index === 0 ? bookIntro(outline, config, slug) : null;
        // Keep the text used to synthesize this recording when replacing only its tags.
        let narrationText = recording?.narrationText;
        const metadata = {...config, title: outline.title || config.title || slug,
            trackTitle: index === 0 ? (intro.title + ' - Introduction') :
                (outline.chapters[index - 1].chaptertitle || outline.chapters[index - 1].title || 'Chapter ' + index)};
        const introKey = intro ? introNarrationKey(intro, config) : null;
        const previousIntroKey = intro ? recordedIntroKey(recording) : null;
        const encode = !existing || Boolean(previousIntroKey && previousIntroKey !== introKey);
        let artwork = await audioArtwork(paths, index);
        let buffers;
        if (encode) {
            // Detect missing tooling before incurring generation charges.
            await runTool('ffmpeg', ['-version'], paths.audioDir);
            if (!artwork.cover) backgroundGenerateCover(slug, paths, config, outline);
            if (index === 0) {
                await ensureVideoIntro(slug, paths, config, {intro, introKey});
                buffers = [await fs.promises.readFile(paths.videoIntroAudio)];
                narrationText = intro.text;
            } else {
                if (!await fileExists(paths.chapterFile(index))) await ensureChaptersThrough(index, slug, paths, outline, config);
                narrationText = await chapterNarrationText(paths, index, outline);
                if (!narrationText) throw new Error('Missing narration text for chapter ' + index);
                logInfo('Generating audio for chapter ' + index + ' of story ' + slug);
                buffers = await textToSpeech(narrationText, {model: config.ttsModel, voice: config.voice,
                    instructions: config.ttsInstructions, label: slug + ' chapter ' + index});
            }
            // Artwork may have finished generating while narration was prepared.
            artwork = await audioArtwork(paths, index);
        }

        const text = narrationText ?? (intro ? intro.text : await chapterNarrationText(paths, index, outline));
        const language = outline.language || config.language;
        const textKey = text?.trim() ? createHash('sha256').update(JSON.stringify([text, language])).digest('hex') : null;
        const python = textKey ? config.subtitlePython : '';
        const cacheKey = JSON.stringify({format: 2, artwork: artwork.versions,
            title: metadata.trackTitle, album: metadata.title, artist: metadata.author || '', textKey, python});
        if (!encode && recording?.key === cacheKey) return;
        // A legacy recording can lack both the original text and the artwork.
        if (!encode && !recording && !textKey && !artwork.cover && !artwork.illustration) return;

        const cachedTiming = recording?.timing;
        let timing = !encode && cachedTiming?.textKey === textKey &&
            (!python || cachedTiming.python === python) ? cachedTiming : null;
        if (textKey) {
            metadata.transcript = {text, language, async getCues(tagged, dir) {
                if (!timing && python) {
                    logInfo('Aligning MP3 transcript for track ' + index + ' of story ' + slug);
                    const cues = await mp3SubtitleCues(python, tagged, text, language, dir);
                    timing = {textKey, python, cues};
                }
                return timing?.cues;
            }};
        }
        if (encode) {
            await publishMp3(file, buffers, index, metadata, artwork.cover, artwork.illustration);
            logInfo('Finished audio for track ' + index + ' of story ' + slug);
        } else {
            logInfo('Updating MP3 tags for track ' + index + ' of story ' + slug);
            await retagMp3(file, index, metadata, artwork.cover, artwork.illustration);
        }
        await writeFileAtomic(paths.audioArtworkCache(index), JSON.stringify({
            key: cacheKey, version: await getImageVersion(file), introKey, narrationText, timing
        }), 'utf8');
    });
}

function backgroundGenerateChapter(index, slug, paths, outline, storyConfig) {
    if (!outline || !outline.chapters || index > outline.chapters.length) return;
    setImmediate(function () {
        ensureChaptersThrough(index, slug, paths, outline, storyConfig).catch(function (e) {
            console.error('Background chapter generation failed for', slug, index, e);
        });
    });
}

function backgroundGenerateAudio(index, slug, paths, outline, storyConfig) {
    if (!outline || !outline.chapters || index > outline.chapters.length) return;
    setImmediate(function () {
        ensureAudio(index, slug, paths, outline, storyConfig)
            .catch(function (e) {
                console.error('Background audio generation failed for', slug, index, e);
            });
    });
}

async function serveOutline(slug, serverConfig) {
    const baseDir = serverConfig.storiesDir || STORIES_DIR;
    const paths = pathForStory(baseDir, slug);
    const storyConfRaw = await loadStoryConfig(paths);
    if (!storyConfRaw) return buildMissing();
    const storyConfig = normalizeStoryConfig(storyConfRaw, serverConfig);
    storyConfig.slug = slug;
    storyConfig.storiesDir = baseDir;

    const outlineResult = await ensureOutline(slug, paths, storyConfig);
    return buildOutlineResponse(outlineResult.content);
}

async function serveChapterMarkdown(slug, chapterIndex, serverConfig) {
    const baseDir = serverConfig.storiesDir || STORIES_DIR;
    const paths = pathForStory(baseDir, slug);
    const storyConfRaw = await loadStoryConfig(paths);
    if (!storyConfRaw) return buildMissing();
    const storyConfig = normalizeStoryConfig(storyConfRaw, serverConfig);
    storyConfig.slug = slug;
    storyConfig.storiesDir = baseDir;

    const outlineResult = await ensureOutline(slug, paths, storyConfig);
    const outline = outlineResult.outline;
    if (!outline.chapters || outline.chapters.length < chapterIndex) return buildMissing();

    if (!await fileExists(paths.chapterFile(chapterIndex))) {
        await ensureChaptersThrough(chapterIndex, slug, paths, outline, storyConfig);
    }
    const text = await readChapter(paths, chapterIndex, outline);
    if (chapterIndex < outline.chapters.length) {
        backgroundGenerateChapter(chapterIndex + 1, slug, paths, outline, storyConfig);
    }
    return buildMarkdownResponse(text);
}

async function serveChapterAudio(slug, chapterIndex, serverConfig, method, range, response) {
    const baseDir = serverConfig.storiesDir || STORIES_DIR;
    const paths = pathForStory(baseDir, slug);
    const storyConfRaw = await loadStoryConfig(paths);
    if (!storyConfRaw) return buildMissing();
    const storyConfig = normalizeStoryConfig(storyConfRaw, serverConfig);
    storyConfig.slug = slug;
    storyConfig.storiesDir = baseDir;

    const outlineResult = await ensureOutline(slug, paths, storyConfig);
    const outline = outlineResult.outline;
    if (!outline.chapters?.length || chapterIndex < 0 || outline.chapters.length < chapterIndex) return buildMissing();

    // Probes never synthesize narration or rewrite artwork tags, including track 0.
    if (method === 'HEAD') {
        return await fileExists(paths.audioFile(chapterIndex))
            ? audioResponse(paths.audioFile(chapterIndex), method, range)
            : {statusCode: 200, headers: {'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes'}};
    }
    await ensureAudio(chapterIndex, slug, paths, outline, storyConfig);
    if (response && (response.destroyed || response.writableEnded)) return;
    if (method === 'GET' && !range && chapterIndex < outline.chapters.length) {
        backgroundGenerateAudio(chapterIndex + 1, slug, paths, outline, storyConfig);
    }
    return audioResponse(paths.audioFile(chapterIndex), method, range);
}

async function ensureZip(slug, paths, outline, storyConfig) {
    return generateOnce('zip:' + paths.base, async () => {
        await ensureDir(paths.audioDir);
        await runTool('zip', ['-v'], paths.audioDir);
        const names = [];
        for (let i = 0; i <= outline.chapters.length; i++) {
            await ensureAudio(i, slug, paths, outline, storyConfig);
            names.push(path.basename(paths.audioFile(i)));
        }
        const audioNames = [...names];
        const signature = async () => JSON.stringify({format: 1,
            outline: await getImageVersion(paths.outline),
            audio: await Promise.all(audioNames.map(name => getImageVersion(path.join(paths.audioDir, name))))});
        const current = await signature();
        const previous = await fs.promises.readFile(paths.zipCache, 'utf8').catch(error => {
            if (error.code === 'ENOENT') return null;
            throw error;
        });
        if (previous === current && await fileExists(paths.zipFile)) return paths.zipFile;
        await writeFileAtomic(paths.playlistFile, playlist(outline), 'utf8');
        names.push(path.basename(paths.playlistFile));
        const tmp = paths.zipFile + '.tmp.zip';
        try {
            await fs.promises.rm(tmp, {force: true});
            await runTool('zip', ['-q', '-0', tmp, ...names], paths.audioDir);
            // The archive must describe the same audio versions it was built from.
            if (await signature() !== current) throw new Error('Audio changed during archive generation; retry');
            await fs.promises.rename(tmp, paths.zipFile);
            await writeFileAtomic(paths.zipCache, current, 'utf8');
            return paths.zipFile;
        } finally {
            await fs.promises.rm(tmp, {force: true});
        }
    });
}

function buildEpubXhtml(title, lang, bodyHtml) {
    const safeLang = (lang || 'en').split(/[_-]/)[0] || 'en';
    return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE html>',
        '<html xmlns="http://www.w3.org/1999/xhtml" lang="' + xmlEscape(safeLang) + '" xml:lang="' + xmlEscape(safeLang) + '">',
        '<head>',
        '  <meta charset="utf-8" />',
        '  <title>' + xmlEscape(title || '') + '</title>',
        '  <link rel="stylesheet" type="text/css" href="../styles.css" />',
        '</head>',
        '<body>',
        bodyHtml,
        '</body>',
        '</html>',
        ''
    ].join('\n');
}

function buildEpubNav(outline, title, hasCharacters) {
    const safeTitle = xmlEscape(title);
    const items = (outline.chapters || []).map(function (ch, idx) {
        const i = idx + 1;
        const padded = String(i).padStart(3, '0');
        const title = ch.chaptertitle || ch.title || ('Chapter ' + i);
        return '      <li><a href="chapters/chapter-' + padded + '.xhtml">' + xmlEscape(title) + '</a></li>';
    }).join('\n');
    return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE html>',
        '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">',
        '<head>',
        '  <meta charset="utf-8" />',
        '  <title>' + safeTitle + '</title>',
        '</head>',
        '<body>',
        '  <nav epub:type="toc" id="toc">',
        '    <h1>' + safeTitle + '</h1>',
        '    <ol>',
        items,
        ...(hasCharacters ? ['      <li><a href="chapters/characters.xhtml">Characters</a></li>'] : []),
        '    </ol>',
        '  </nav>',
        '</body>',
        '</html>',
        ''
    ].join('\n');
}

function buildEpubNcx(identifier, outline, title, hasCharacters) {
    const safeTitle = xmlEscape(title);
    const navPoints = (outline.chapters || []).map(function (ch, idx) {
        const i = idx + 1;
        const padded = String(i).padStart(3, '0');
        const title = ch.chaptertitle || ch.title || ('Chapter ' + i);
        return [
            '  <navPoint id="navPoint-' + i + '" playOrder="' + i + '">',
            '    <navLabel><text>' + xmlEscape(title) + '</text></navLabel>',
            '    <content src="chapters/chapter-' + padded + '.xhtml" />',
            '  </navPoint>'
        ].join('\n');
    });
    if (hasCharacters) {
        navPoints.push('  <navPoint id="navPoint-characters" playOrder="' + (navPoints.length + 1) + '">' +
            '<navLabel><text>Characters</text></navLabel><content src="chapters/characters.xhtml" /></navPoint>');
    }
    return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">',
        '<head>',
        '  <meta name="dtb:uid" content="' + xmlEscape(identifier) + '" />',
        '  <meta name="dtb:depth" content="1" />',
        '  <meta name="dtb:totalPageCount" content="0" />',
        '  <meta name="dtb:maxPageNumber" content="0" />',
        '</head>',
        '<docTitle><text>' + safeTitle + '</text></docTitle>',
        '<navMap>',
        navPoints.join('\n'),
        '</navMap>',
        '</ncx>',
        ''
    ].join('\n');
}

async function epubMetadata(outline, storyConfig, outlineFile) {
    const mainTitle = String(outline.title || '').trim() || String(storyConfig.title || '').trim() || 'Story';
    const subtitle = String(outline.subtitle || '').trim();
    let generatedAt = typeof outline.generatedAt === 'string' ? Date.parse(outline.generatedAt) : NaN;
    if (!Number.isFinite(generatedAt)) {
        const {birthtimeMs, mtimeMs} = await fs.promises.stat(outlineFile);
        // Older outlines and SPA imports may only have a filesystem timestamp.
        generatedAt = birthtimeMs > 0 ? Math.min(birthtimeMs, mtimeMs) : mtimeMs;
    }
    return {
        // Reading systems consistently display the first dc:title.
        title: subtitle && subtitle !== mainTitle ? mainTitle + ': ' + subtitle : mainTitle,
        date: new Date(generatedAt).toISOString().slice(0, 10),
        lang: (storyConfig.language || 'en').split(/[_-]/)[0] || 'en',
        description: String(outline.description || '').trim()
    };
}

function buildEpubOpf(identifier, outline, metadata, images, hasCharacters) {
    const {title, date, lang, description} = metadata;
    const modified = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    const chapterItems = (outline.chapters || []).map(function (ch, idx) {
        const i = idx + 1;
        const padded = String(i).padStart(3, '0');
        return '    <item id="ch' + i + '" href="chapters/chapter-' + padded + '.xhtml" media-type="application/xhtml+xml" />';
    }).join('\n');
    const spineItems = (outline.chapters || []).map(function (ch, idx) {
        const i = idx + 1;
        return '    <itemref idref="ch' + i + '" />';
    }).join('\n');
    const imageItems = images.map(image => '    <item id="' + image.id + '" href="images/' + image.name +
        '" media-type="' + image.mime + '"' + (image.id === 'cover-image' ? ' properties="cover-image"' : '') + ' />');
    return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="bookid" version="3.0" xml:lang="' + xmlEscape(lang) + '">',
        '  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">',
        '    <dc:identifier id="bookid">' + xmlEscape(identifier) + '</dc:identifier>',
        '    <dc:title>' + xmlEscape(title) + '</dc:title>',
        '    <dc:language>' + xmlEscape(lang) + '</dc:language>',
        '    <dc:creator>Dreamweaver Talespin</dc:creator>',
        '    <dc:publisher>www.stoerr.net</dc:publisher>',
        '    <dc:date>' + date + '</dc:date>',
        (description ? '    <dc:description>' + xmlEscape(description) + '</dc:description>' : ''),
        '    <meta property="dcterms:modified">' + xmlEscape(modified) + '</meta>',
        '  </metadata>',
        '  <manifest>',
        '    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />',
        '    <item id="toc" href="toc.ncx" media-type="application/x-dtbncx+xml" />',
        '    <item id="css" href="styles.css" media-type="text/css" />',
        ...imageItems,
        chapterItems,
        ...(hasCharacters ? ['    <item id="characters" href="chapters/characters.xhtml" media-type="application/xhtml+xml" />'] : []),
        '  </manifest>',
        '  <spine toc="toc">',
        spineItems,
        ...(hasCharacters ? ['    <itemref idref="characters" />'] : []),
        '  </spine>',
        '</package>',
        ''
    ].filter(function (line) { return line !== ''; }).join('\n');
}

async function collectEpubArtwork(paths, outline) {
    const cover = await getImageVersion(paths.cover);
    const chapters = await Promise.all(outline.chapters.map(async (_, index) => {
        const file = paths.chapterImage(index + 1);
        const version = await getImageVersion(file);
        return version ? {file, version} : null;
    }));
    const sheets = await Promise.all(storyCharacters(outline).map(async (character, index) => {
        const number = index + 1;
        let file = path.join(paths.charactersDir, characterSheetFilename(number, character.name));
        let version = await getImageVersion(file);
        if (!version) {
            file = paths.legacyCharacterSheet(number);
            version = await getImageVersion(file);
        }
        return version ? {...character, file, version, number} : null;
    }));
    return {cover, chapters, sheets: sheets.filter(Boolean)};
}

async function ensureEpub(slug, paths, outline, storyConfig) {
    return generateOnce('epub:' + slug, async () => {
        const metadata = await epubMetadata(outline, storyConfig, paths.outline);
        let artwork = await collectEpubArtwork(paths, outline);
        const serialize = () => JSON.stringify({format: 3, metadata, artwork});
        if (await fileExists(paths.epubFile)) {
            const previous = await fs.promises.readFile(paths.epubArtworkCache, 'utf8').catch(error => {
                if (error.code === 'ENOENT') return null;
                throw error;
            });
            if (previous === serialize()) return paths.epubFile;
        }
        try {
            if (!artwork.cover) {
                await ensureCover(slug, paths, storyConfig, outline);
                artwork = await collectEpubArtwork(paths, outline);
            }
            await buildEpub(slug, paths, outline, storyConfig, metadata, artwork);
            await writeFileAtomic(paths.epubArtworkCache, serialize(), 'utf8');
            return paths.epubFile;
        } finally {
            await fs.promises.rm(paths.epubDir, {recursive: true, force: true});
        }
    });
}

async function buildEpub(slug, paths, outline, storyConfig, metadata, artwork) {
    await ensureDir(paths.base);
    await fs.promises.rm(paths.epubDir, {recursive: true, force: true});
    await ensureDir(paths.epubDir);
    await runTool('zip', ['-v'], paths.epubDir);

    const metaInfDir = path.join(paths.epubDir, 'META-INF');
    const oebpsDir = path.join(paths.epubDir, 'OEBPS');
    const chaptersDir = path.join(oebpsDir, 'chapters');
    const imagesDir = path.join(oebpsDir, 'images');
    await ensureDir(metaInfDir);
    await ensureDir(oebpsDir);
    await ensureDir(chaptersDir);
    await ensureDir(imagesDir);

    const total = outline && outline.chapters ? outline.chapters.length : 0;
    logInfo('Preparing epub for story ' + slug + ' (' + total + ' chapters)');
    await ensureChaptersThrough(total, slug, paths, outline, storyConfig);

    await fs.promises.writeFile(path.join(paths.epubDir, 'mimetype'), 'application/epub+zip');
    const containerXml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">',
        '  <rootfiles>',
        '    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml" />',
        '  </rootfiles>',
        '</container>',
        ''
    ].join('\n');
    await fs.promises.writeFile(path.join(metaInfDir, 'container.xml'), containerXml);

    const css = [
        'body { font-family: "Georgia", serif; line-height: 1.6; margin: 5%; }',
        'h1, h2 { font-family: "Georgia", serif; }',
        'h1 { font-size: 1.6em; margin-top: 0.6em; }',
        'h2 { font-size: 1.3em; margin-top: 1em; }',
        'p { margin: 0 0 1em 0; }',
        '.chapter-description { margin: 1em 8%; font-family: sans-serif; font-style: italic; }',
        'figure { margin: 0 0 1em; break-inside: avoid; }',
        'figure img { display: block; max-width: 100%; height: auto; margin: 0 auto; }'
    ].join('\n');
    await fs.promises.writeFile(path.join(oebpsDir, 'styles.css'), css);

    const identifier = 'story:' + slug;
    const images = [];
    async function embedImage(file, id, name, optional = false) {
        const data = await fs.promises.readFile(file).catch(error => {
            if (optional && error.code === 'ENOENT') return null;
            throw error;
        });
        if (!data) return null;
        const png = isPng(data);
        const image = {id, name: name + (png ? '.png' : '.jpg'), mime: png ? 'image/png' : 'image/jpeg'};
        await fs.promises.writeFile(path.join(imagesDir, image.name), data);
        images.push(image);
        return image;
    }
    function illustration(image, alt) {
        return '<figure><img src="../images/' + image.name + '" alt="' + xmlEscape(alt) + '" /></figure>';
    }

    await embedImage(paths.cover, 'cover-image', 'cover');
    for (var j = 0; j < total; j++) {
        const idx = j + 1;
        const padded = String(idx).padStart(3, '0');
        const chapterInfo = outline.chapters[j] || {};
        const chapterTitle = chapterInfo.chaptertitle || chapterInfo.title || ('Chapter ' + idx);
        const description = (chapterInfo.chaptershortdescription || chapterInfo.description || '').trim();
        const asset = artwork.chapters[j];
        const image = asset ? await embedImage(asset.file, 'chapter-art-' + idx, 'chapter-' + padded, true) : null;
        const markdown = await fs.promises.readFile(paths.chapterFile(idx), 'utf8');
        const cleaned = normalizeChapterBody(markdown, chapterTitle, description);
        const body = [
            '<h1>' + xmlEscape('Chapter ' + idx + ': ' + chapterTitle) + '</h1>',
            image ? illustration(image, chapterTitle) : '',
            description ? '<blockquote class="chapter-description">' + markdownToXhtmlBody(description) + '</blockquote>' : '',
            markdownToXhtmlBody(cleaned)
        ].join('\n');
        const xhtml = buildEpubXhtml(chapterTitle, storyConfig.language, body);
        await fs.promises.writeFile(path.join(chaptersDir, 'chapter-' + padded + '.xhtml'), xhtml);
    }

    const characterSections = [];
    for (const sheet of artwork.sheets) {
        const image = await embedImage(sheet.file, 'character-art-' + sheet.number, 'character-' + sheet.number, true);
        if (!image) continue;
        const name = sheet.name || 'Character ' + sheet.number;
        characterSections.push('<section><h2>' + xmlEscape(name) + '</h2>' + illustration(image, name) +
            (sheet.description ? '<p>' + xmlEscape(sheet.description) + '</p>' : '') + '</section>');
    }
    const hasCharacters = characterSections.length > 0;
    if (hasCharacters) {
        const xhtml = buildEpubXhtml('Characters', storyConfig.language, '<h1>Characters</h1>\n' + characterSections.join('\n'));
        await fs.promises.writeFile(path.join(chaptersDir, 'characters.xhtml'), xhtml);
    }
    const navXhtml = buildEpubNav(outline, metadata.title, hasCharacters);
    await fs.promises.writeFile(path.join(oebpsDir, 'nav.xhtml'), navXhtml);
    const tocNcx = buildEpubNcx(identifier, outline, metadata.title, hasCharacters);
    await fs.promises.writeFile(path.join(oebpsDir, 'toc.ncx'), tocNcx);
    const opf = buildEpubOpf(identifier, outline, metadata, images, hasCharacters);
    await fs.promises.writeFile(path.join(oebpsDir, 'content.opf'), opf);

    const tmp = path.join(paths.epubDir, 'book.epub');
    await runTool('zip', ['-q', '-X0', tmp, 'mimetype'], paths.epubDir);
    await runTool('zip', ['-q', '-X9', '-r', tmp, 'META-INF', 'OEBPS'], paths.epubDir);
    await fs.promises.rename(tmp, paths.epubFile);
    logInfo('Finished epub for story ' + slug);
}

function storyCharacters(outline) {
    if (!Array.isArray(outline?.characters)) return [];
    return outline.characters.map(character => ({
        name: typeof character?.name === 'string' ? character.name.trim() : '',
        description: typeof character?.description === 'string' ? character.description.trim() : '',
        characterDetails: typeof character?.characterDetails === 'string' ? character.characterDetails.trim() : ''
    })).filter(character => character.name || character.description || character.characterDetails);
}

function characterSheetJobKey(slug, filename) {
    return 'character-sheet:' + slug + ':' + filename;
}

async function generateStoryImage(file, prompt, storyConfig, references, caption) {
    const dimensions = /^([1-9][0-9]{0,3})x([1-9][0-9]{0,3})$/i.exec(storyConfig.imageSize);
    const width = Number(dimensions?.[1]);
    const height = Number(dimensions?.[2]);
    if (!dimensions || Math.max(width, height) > 3840) {
        throw new Error('Invalid imageSize. Use WIDTHxHEIGHT with both dimensions from 1 to 3840 pixels.');
    }
    const {imageModel: model, imageQuality: quality} = storyConfig;
    const apiWidth = Math.ceil(width / 16) * 16;
    const apiHeight = Math.ceil(height / 16) * 16;
    const pixels = apiWidth * apiHeight;
    const supportsCustomSize = /^gpt-image-2(?:\.[56]-(?:flare|sunburst))?(?:-|$)/.test(model);
    let size = width === height ? '1024x1024' : width > height ? '1536x1024' : '1024x1536';
    if (supportsCustomSize && pixels >= 655360 && pixels <= 8294400 && Math.max(apiWidth, apiHeight) <= 3 * Math.min(apiWidth, apiHeight)) {
        size = apiWidth + 'x' + apiHeight;
    }
    const image = await generateImage(prompt, {model, quality, size, references});
    if (!caption && size === width + 'x' + height) {
        await writeFileAtomic(file, image);
    } else {
        await publishImage(file, image, {width, height, caption});
    }
}

async function ensureCharacterSheet(slug, paths, storyConfig, outline, character, number, {regenerate = false, changes = ''} = {}) {
    const filename = characterSheetFilename(number, character.name);
    const file = path.join(paths.charactersDir, filename);
    if (!regenerate && await fileExists(file)) return;
    return generateOnce(characterSheetJobKey(slug, filename), async () => {
        if (!regenerate && await fileExists(file)) return;
        await ensureDir(paths.charactersDir);
        const name = character.name || 'Character ' + number;
        const currentSheet = regenerate && await fileExists(file);
        const referenceFile = currentSheet ? file : paths.legacyCharacterSheet(number);
        const references = (currentSheet || await fileExists(referenceFile)) ? [await fs.promises.readFile(referenceFile)] : [];
        const localCaption = await canRenderImageCaption();
        const captionInstruction = localCaption
            ? 'Leave the bottom 12 percent clear for a caption to be added later. Do not render text.'
            : 'Include one readable caption centered near the bottom, inset from the edges. Its exact text must be ' +
                JSON.stringify(name.replace(/[\u0000\r\n\t]+/g, ' ')) + '. Do not include any other text.';
        const prompt = [
            'Create a character design sheet for a book illustration in warm pastel colors with a gentle style.',
            'Arrange a full-body front view, a full-body three-quarter view and a face close-up clearly on a neutral backdrop, fitting the image proportions.',
            'Keep identifying features, proportions, clothing, and colors consistent in each view. Do not show any other characters.',
            ...(references.length ? ['Use the attached sheet as the visual reference. Preserve the character’s appearance and visual style except where the requested changes specify otherwise.'] : []),
            'Story: ' + (outline.title || storyConfig.title || slug),
            'Story context: ' + (outline.description || ''),
            'Character: ' + name,
            'Description: ' + character.description,
            ...(changes ? ['Apply the following requested visual changes consistently across the views. These changes take precedence over the existing visual details:', changes] : []),
            captionInstruction
        ].join('\n');
        logInfo('Generating character sheet ' + number + ' for story ' + slug);
        await generateStoryImage(file, prompt, storyConfig, references, localCaption ? name : undefined);
        logInfo('Finished character sheet ' + number + ' for story ' + slug);
    }).catch(error => {
        logError('Failed generating character sheet ' + number + ' for story ' + slug, error);
        throw error;
    });
}

function ensureCharacterSheets(slug, paths, storyConfig, outline, characters) {
    if (!characters.length) return Promise.resolve();
    return generateOnce('character-sheets:' + slug, async () => {
        const failures = [];
        // Bound simultaneous image requests while allowing each finished sheet to be published immediately.
        const batchSize = 3;
        for (let offset = 0; offset < characters.length; offset += batchSize) {
            const batch = characters.slice(offset, offset + batchSize);
            const results = await Promise.allSettled(batch.map((character, index) =>
                ensureCharacterSheet(slug, paths, storyConfig, outline, character, offset + index + 1)));
            for (const result of results) {
                if (result.status === 'rejected') failures.push(result.reason);
            }
        }
        if (failures.length) throw new AggregateError(failures, 'Some character sheets could not be generated');
    });
}

async function loadCharacterSheetReferences(paths, characters) {
    const files = characters.map((character, index) =>
        path.join(paths.charactersDir, characterSheetFilename(index + 1, character.name)));
    if (files.length <= MAX_IMAGE_REFERENCES) {
        return Promise.all(files.map(file => fs.promises.readFile(file)));
    }
    // The edit endpoint accepts a limited number of inputs. Pack every sheet into ordered grids for larger casts.
    const dir = await fs.promises.mkdtemp(path.join(paths.charactersDir, '.image-references-'));
    const gridSize = Math.ceil(files.length / MAX_IMAGE_REFERENCES);
    const grids = [];
    try {
        // Keep a snapshot even if a character sheet is replaced while the grids are rendered.
        const links = await Promise.allSettled(files.map((file, index) =>
            fs.promises.link(file, path.join(dir, 'sheet-' + (index + 1) + '.jpg'))));
        const failedLink = links.find(result => result.status === 'rejected');
        if (failedLink) throw failedLink.reason;
        for (let offset = 0; offset < files.length; offset += gridSize) {
            const frames = Math.min(gridSize, files.length - offset);
            const columns = Math.ceil(Math.sqrt(frames));
            const rows = Math.ceil(frames / columns);
            const width = Math.max(16, Math.floor(Math.min(384, 1536 / Math.max(columns, rows)) / 16) * 16);
            const height = width * 9 / 16;
            const grid = path.join(dir, grids.length + '.jpg');
            await runTool('ffmpeg', [
                '-nostdin', '-loglevel', 'error', '-reinit_filter', '0', '-start_number', String(offset + 1), '-i', 'sheet-%d.jpg',
                '-vf', `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=white,setsar=1,tile=${columns}x${rows}:nb_frames=${frames}:padding=4:color=white`,
                '-frames:v', '1', '-update', '1', grid
            ], dir);
            grids.push(await fs.promises.readFile(grid));
        }
        return grids;
    } finally {
        await fs.promises.rm(dir, {recursive: true, force: true});
    }
}

function ensureCover(slug, paths, storyConfig, outline, {regenerate = false, changes = ''} = {}) {
    const started = Date.now();
    const key = 'cover:' + slug;
    return generateOnce(key, async () => {
        if (!regenerate && await fileExists(paths.cover)) return;
        await ensureDir(paths.base);
        if (!outline) throw new Error('Outline required for cover generation');
        const meta = [
            'Title: ' + (outline.title || storyConfig.title || slug),
            'Subtitle: ' + (outline.subtitle || ''),
            'Description: ' + (outline.description || '')
        ];
        const characters = storyCharacters(outline);
        if (characters.length) {
            meta.push('Use the attached character sheets as visual references for any characters you depict. ' +
                'They match the numbered descriptions below in order. If an image contains a grid of sheets, read it left to right and top to bottom. ' +
                'Compose a single cover scene. ' +
                'Show only the characters that suit the scene - it is more important that the scene conveys the story\'s mood and themes.');
            meta.push(...characters.map((character, index) =>
                (index + 1) + '. ' + [character.name, character.description].filter(Boolean).join(': ')));
        }
        if (changes) meta.push('Additional visual direction for this cover:', changes);
        const prompt = 'Cover art for a book, warm pastel colors, gentle illustration, no text. ' +
            'Create the image for the book, not an image of the book itself. ' +
            'Use an appropriate image for the following story info:\n' + meta.join('\n');
        await ensureCharacterSheets(slug, paths, storyConfig, outline, characters);
        const references = await loadCharacterSheetReferences(paths, characters);
        logInfo('Generating cover for story ' + slug);
        await generateStoryImage(paths.cover, prompt, storyConfig, references);
        logInfo('Finished cover for story ' + slug);
    }).catch(e => {
        logError('Failed generating cover for story ' + slug + ' after ' + (Date.now() - started) + ' ms', e);
        throw e;
    });
}

function backgroundGenerateCover(slug, paths, storyConfig, outline, options) {
    if (jobs.has('cover:' + slug)) return;
    ensureCover(slug, paths, storyConfig, outline, options).catch(() => {}); // ensureCover logs failures.
}

const chapterImageQueues = new Map();

function backgroundGenerateChapterImages(slug, paths, storyConfig, outline, characters, chapterIndex, changes) {
    const pending = new Set(chapterIndex === null ? outline.chapters.map((_, index) => index + 1) : [chapterIndex]);
    chapterImageQueues.set(slug, {pending, chapterIndex});
    generateChapterImages(slug, paths, storyConfig, outline, characters, pending, changes)
        .catch(error => logError('Chapter images unavailable for story ' + slug, error))
        .finally(() => chapterImageQueues.delete(slug));
}

async function generateChapterImages(slug, paths, storyConfig, outline, characters, pending, changes) {
    const references = await loadCharacterSheetReferences(paths, characters);
    const characterList = characters.map((character, index) =>
        (index + 1) + '. ' + [character.name, character.description].filter(Boolean).join(': '));
    await ensureDir(paths.chaptersDir);
    for (const index of pending) {
        try {
            const chapter = outline.chapters[index - 1];
            const excerpt = await fileExists(paths.chapterFile(index))
                ? (await readChapter(paths, index, outline, false)).slice(0, 6000) : '';
            const prompt = [
                'Create an interior illustration for this specific book chapter in warm pastel colors with a gentle style.',
                'Show one representative scene from the chapter. Use its setting and action, and include only characters present in that scene.',
                'Create a single full-bleed illustration without text, captions, book mockups, or reference-sheet panels.',
                'Book: ' + (outline.title || storyConfig.title || slug),
                'Chapter: ' + (chapter.chaptertitle || chapter.title || index),
                'Summary: ' + (chapter.chaptershortdescription || chapter.description || ''),
                'Chapter details: ' + (chapter.chapterdetails || ''),
                ...(excerpt ? ['Chapter excerpt:', excerpt] : []),
                ...(references.length ? [
                    'Use the attached sheets to match the appearance of any characters you depict. The sheets match the numbered list below in order. Within a grid, read left to right and top to bottom.',
                    ...characterList
                ] : []),
                ...(changes ? ['Additional visual direction for this chapter illustration:', changes] : [])
            ].join('\n');
            logInfo('Generating image for chapter ' + index + ' of story ' + slug);
            await generateStoryImage(paths.chapterImage(index), prompt, storyConfig, references);
            logInfo('Finished image for chapter ' + index + ' of story ' + slug);
        } catch (error) {
            logError('Failed generating image for chapter ' + index + ' of story ' + slug, error);
        } finally {
            pending.delete(index);
        }
    }
}

async function serveChapterImage(slug, index, serverConfig, method) {
    const paths = pathForStory(serverConfig.storiesDir || STORIES_DIR, slug);
    if (!await fileExists(paths.config)) return buildMissing();
    const pending = chapterImageQueues.get(slug)?.pending.has(index);
    const file = paths.chapterImage(index);
    if (await fileExists(file)) {
        if (method === 'HEAD') return {statusCode: 200, headers: {'Content-Type': 'image/jpeg'}};
        const response = buildImageResponse(await fs.promises.readFile(file));
        response.headers['Cache-Control'] = 'no-cache';
        return response;
    }
    return pending ? buildPendingImage() : buildMissing();
}

async function serveChapterImageGeneration(slug, serverConfig, method, chapterIndex = null, changes = '') {
    const paths = pathForStory(serverConfig.storiesDir || STORIES_DIR, slug);
    if (!await fileExists(paths.config)) return buildMissing();
    if (method === 'GET') {
        const pending = [...(chapterImageQueues.get(slug)?.pending || [])];
        const files = await fs.promises.readdir(paths.chaptersDir).catch(error => {
            if (error.code === 'ENOENT') return [];
            throw error;
        });
        const entries = await Promise.all(files.filter(file => /^[0-9]{3,}\.jpg$/.test(file)).map(async file => [
            Number.parseInt(file, 10), await getImageVersion(path.join(paths.chaptersDir, file))
        ]));
        return {statusCode: 200, headers: {'Content-Type': 'application/json', 'Cache-Control': 'no-store'},
            body: JSON.stringify({pending, versions: Object.fromEntries(entries)})};
    }
    const outline = await loadOutline(paths);
    const storyConfRaw = await loadStoryConfig(paths);
    if (!storyConfRaw || !outline?.chapters?.length) return buildMissing();
    if (chapterIndex !== null && !outline.chapters[chapterIndex - 1]) return buildMissing();
    const characters = storyCharacters(outline);
    const sheets = characters.map((character, i) => characterSheetFilename(i + 1, character.name));
    const ready = await Promise.all(sheets.map(file => fileExists(path.join(paths.charactersDir, file))));
    const active = chapterImageQueues.get(slug);
    if (active) {
        if (!changes && active.chapterIndex === chapterIndex) return buildPendingImage();
        return buildConflict('Wait for the current chapter image generation to finish.');
    }
    if (ready.includes(false) || sheets.some(file => jobs.has(characterSheetJobKey(slug, file)))) {
        return buildConflict('Wait for the character sheets to finish before generating chapter images.');
    }
    backgroundGenerateChapterImages(slug, paths, normalizeStoryConfig(storyConfRaw, serverConfig), outline, characters, chapterIndex, changes);
    return buildPendingImage();
}

// Serialize video rendering across stories; requests for the same story
// share its in-flight job, just like audio/ZIP generation.
let videoQueue = Promise.resolve();

async function collectVideoSources(paths, outline, config, slug) {
    const intro = bookIntro(outline, config, slug);
    const introKey = introNarrationKey(intro, config);
    const coverVersion = await getImageVersion(paths.cover);
    const chapters = await Promise.all(outline.chapters.map(async (chapter, i) => {
        const image = paths.chapterImage(i + 1);
        const audio = paths.audioFile(i + 1);
        const [imageVersion, audioVersion] = await Promise.all([getImageVersion(image), getImageVersion(audio)]);
        const title = chapter.chaptertitle || chapter.title || 'Chapter ' + (i + 1);
        let text;
        let textVersion = null;
        if (config.subtitlePython) {
            const audioInfo = audioVersion ? await readOptionalJson(paths.audioArtworkCache(i + 1)) : null;
            if (audioInfo?.version === audioVersion && typeof audioInfo.narrationText === 'string') {
                text = audioInfo.narrationText;
                textVersion = 'recorded:' + audioVersion;
            } else {
                textVersion = await getImageVersion(paths.chapterFile(i + 1));
            }
        }
        return {image, audio, imageVersion, audioVersion, title, textVersion, text};
    }));
    return {
        chapters,
        intro: {...intro, image: paths.cover, audio: paths.videoIntroAudio},
        introKey,
        coverVersion,
        subtitles: Boolean(config.subtitlePython),
        missingImages: chapters.flatMap((chapter, i) => chapter.imageVersion ? [] : [i + 1]),
        missingAudio: chapters.flatMap((chapter, i) => chapter.audioVersion ? [] : [i + 1]),
        signature: JSON.stringify({format: VIDEO_FORMAT_VERSION, outline: await getImageVersion(paths.outline),
            cover: coverVersion, intro: introKey, introAudio: await getImageVersion(paths.videoIntroAudio),
            subtitles: config.subtitlePython || '', language: outline.language || config.language,
            sources: chapters.map(({imageVersion, audioVersion, textVersion}) => [imageVersion, audioVersion, textVersion])})
    };
}

async function videoIsCurrent(paths, sources) {
    if (!sources.coverVersion || sources.missingImages.length || sources.missingAudio.length ||
        !await fileExists(paths.videoFile) || !await fileExists(paths.videoChapters) ||
        (sources.subtitles && !await fileExists(paths.videoSubtitles))) return false;
    const previous = await fs.promises.readFile(paths.videoCache, 'utf8').catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
    });
    return previous === sources.signature;
}

function requireVideoImages(sources) {
    if (sources.missingImages.length) {
        const error = new Error('Generate the illustrations for chapters ' + sources.missingImages.join(', ') + ' first.');
        error.code = 'VIDEO_IMAGES_MISSING';
        throw error;
    }
}

async function ensureVideoIntro(slug, paths, config, sources) {
    return generateOnce('video-intro:' + paths.base, async () => {
        const previous = await fs.promises.readFile(paths.videoIntroCache, 'utf8').catch(error => {
            if (error.code === 'ENOENT') return null;
            throw error;
        });
        const version = await getImageVersion(paths.videoIntroAudio);
        if (version && previous === JSON.stringify({key: sources.introKey, version})) return;
        await runTool('ffmpeg', ['-version'], paths.base);
        logInfo('Generating video introduction for ' + slug);
        const buffers = await textToSpeech(sources.intro.text, {model: config.ttsModel, voice: config.voice,
            instructions: config.ttsInstructions, label: slug + ' video introduction'});
        await writeFileAtomic(paths.videoIntroAudio, Buffer.concat(buffers));
        await writeFileAtomic(paths.videoIntroCache, JSON.stringify({
            key: sources.introKey, version: await getImageVersion(paths.videoIntroAudio)
        }), 'utf8');
    });
}

async function currentVideoTitleCard(paths, intro, coverVersion, config) {
    if (!coverVersion) return null;
    const key = titleCardCacheKey(intro, coverVersion, config);
    const previous = await fs.promises.readFile(paths.videoTitleCardCache, 'utf8').catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
    });
    const version = await getImageVersion(paths.videoTitleCard);
    return version && previous === JSON.stringify({key, version}) ? paths.videoTitleCard : null;
}

async function ensureVideoTitleCard(slug, paths, config, sources) {
    // The story page and video request can arrive concurrently.
    await generateOnce('video-title-card:' + paths.base, async () => {
        const cached = await currentVideoTitleCard(paths, sources.intro, sources.coverVersion, config);
        if (cached) return cached;
        const key = titleCardCacheKey(sources.intro, sources.coverVersion, config);
        if (await getImageVersion(paths.cover) !== sources.coverVersion)
            throw new Error('Book cover changed during title card preparation; retry');
        logInfo('Generating video title card with OpenAI for ' + slug);
        const cover = await fs.promises.readFile(paths.cover);
        await generateStoryImage(paths.videoTitleCard, titleCardPrompt(sources.intro),
            {...config, imageSize: '1280x720'}, [cover]);
        if (await getImageVersion(paths.cover) !== sources.coverVersion)
            throw new Error('Book cover changed during title card generation; retry');
        await writeFileAtomic(paths.videoTitleCardCache, JSON.stringify({
            key, version: await getImageVersion(paths.videoTitleCard)
        }), 'utf8');
        return paths.videoTitleCard;
    });
    const card = await currentVideoTitleCard(paths, sources.intro, sources.coverVersion, config);
    if (!card || await getImageVersion(paths.cover) !== sources.coverVersion)
        throw new Error('Book title card changed during preparation; retry');
    return card;
}

function backgroundGenerateVideoTitleCard(slug, paths, config, outline) {
    (async () => {
        if (!await fileExists(paths.cover)) await ensureCover(slug, paths, config, outline);
        const coverVersion = await getImageVersion(paths.cover);
        if (!coverVersion) return;
        await ensureVideoTitleCard(slug, paths, config, {intro: bookIntro(outline, config, slug), coverVersion});
    })().catch(error => logError('Video title card unavailable for story ' + slug, error));
}

function ensureStoryVideo(slug, paths, config) {
    return generateOnce('video:' + paths.base, () => {
        const job = videoQueue.then(async () => {
            // Recheck after waiting for any other render. Reuse an up-to-date cache.
            const outline = await loadOutline(paths);
            if (!outline?.chapters?.length) throw new Error('Story outline is missing');
            const initial = await collectVideoSources(paths, outline, config, slug);
            requireVideoImages(initial);
            if (await videoIsCurrent(paths, initial)) return;
            logInfo('Preparing video for story ' + slug);
            await checkVideoEncoder(paths.base, config.subtitlePython);
            if (!initial.coverVersion) await ensureCover(slug, paths, config, outline);
            await ensureAudio(0, slug, paths, outline, config);
            await ensureVideoIntro(slug, paths, config, initial);
            for (let i = 1; i <= outline.chapters.length; i++) {
                await ensureAudio(i, slug, paths, outline, config);
                logInfo('Video audio ready for chapter ' + i + '/' + outline.chapters.length + ' of ' + slug);
            }
            const currentOutline = await loadOutline(paths);
            if (JSON.stringify(currentOutline) !== JSON.stringify(outline))
                throw new Error('Story outline changed during video preparation; retry');
            const sources = await collectVideoSources(paths, currentOutline, config, slug);
            requireVideoImages(sources);
            if (sources.missingAudio.length || !sources.coverVersion) throw new Error('Video source media unavailable');
            const titleCard = await ensureVideoTitleCard(slug, paths, config, sources);
            if (config.subtitlePython) {
                for (const [i, chapter] of sources.chapters.entries()) {
                    if (chapter.text !== undefined) continue;
                    if (chapter.textVersion) {
                        chapter.text = await chapterNarrationText(paths, i + 1, currentOutline);
                    } else {
                        logInfo('No source text for video subtitles in chapter ' + (i + 1) + ' of ' + slug);
                    }
                }
            }
            logInfo('Rendering video introduction for ' + slug);
            await publishVideo(paths.videoFile, sources.chapters, {
                title: sources.intro.title,
                intro: {...sources.intro, titleCard},
                chaptersFile: paths.videoChapters,
                subtitlesFile: paths.videoSubtitles,
                python: config.subtitlePython,
                language: currentOutline.language || config.language,
                onProgress(completed, total) {
                    logInfo(completed === total ? 'Combining chapter videos for ' + slug :
                        'Rendering video chapter ' + (completed + 1) + '/' + total + ' of ' + slug);
                },
                async beforePublish() {
                    const latestOutline = await loadOutline(paths);
                    if (JSON.stringify(latestOutline) !== JSON.stringify(currentOutline))
                        throw new Error('Story outline changed during video rendering; retry');
                    const current = await collectVideoSources(paths, latestOutline, config, slug);
                    if (current.signature !== sources.signature) throw new Error('Video source media changed during rendering; retry');
                }
            });
            await writeFileAtomic(paths.videoCache, sources.signature, 'utf8');
            logInfo('Finished video for story ' + slug);
        });
        // A failure must not block other stories from rendering.
        videoQueue = job.catch(() => {});
        return job;
    });
}

async function serveStoryVideo(slug, serverConfig, method, range, response, asset = 'video') {
    const baseDir = serverConfig.storiesDir || STORIES_DIR;
    const paths = pathForStory(baseDir, slug);
    const raw = await loadStoryConfig(paths);
    if (!raw) return buildMissing();
    const outline = await loadOutline(paths);
    if (!outline?.chapters?.length) return buildMissing();
    const config = normalizeStoryConfig(raw, serverConfig);
    if (asset === 'subtitles' && !config.subtitlePython) return buildMissing();
    const files = {
        video: {file: paths.videoFile, type: 'video/mp4', disposition: 'inline'},
        chapters: {file: paths.videoChapters, type: 'text/plain; charset=utf-8', disposition: 'attachment'},
        subtitles: {file: paths.videoSubtitles, type: 'application/x-subrip', disposition: 'attachment'}
    };
    const {file, type, disposition} = files[asset];
    const headers = {'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store',
        'Content-Disposition': disposition + '; filename="' + path.basename(file) + '"'};
    config.slug = slug;
    config.storiesDir = baseDir;
    try {
        const sources = await collectVideoSources(paths, outline, config, slug);
        requireVideoImages(sources);
        if (!await videoIsCurrent(paths, sources)) {
            // HEAD must not trigger paid generation or claim a length for an outdated file.
            if (method === 'HEAD') return {statusCode: 200, headers};
            await ensureStoryVideo(slug, paths, config);
        }
        if (response && (response.destroyed || response.writableEnded)) return;
        const result = await mediaResponse(file, method, range, type);
        result.headers['Content-Disposition'] = headers['Content-Disposition'];
        result.headers['Cache-Control'] = headers['Cache-Control'];
        return result;
    } catch (error) {
        if (error.code === 'VIDEO_IMAGES_MISSING') return {statusCode: 409,
            headers: {'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store'},
            body: method === 'HEAD' ? undefined : error.message};
        throw error;
    }
}

async function serveZip(slug, serverConfig) {
    const baseDir = serverConfig.storiesDir || STORIES_DIR;
    const paths = pathForStory(baseDir, slug);
    const storyConfRaw = await loadStoryConfig(paths);
    if (!storyConfRaw) return buildMissing();
    const storyConfig = normalizeStoryConfig(storyConfRaw, serverConfig);
    storyConfig.slug = slug;
    storyConfig.storiesDir = baseDir;

    const outlineResult = await ensureOutline(slug, paths, storyConfig);
    const outline = outlineResult.outline;
    const file = await ensureZip(slug, paths, outline, storyConfig);
    return buildZipResponse(fs.createReadStream(file));
}

async function serveEpub(slug, serverConfig) {
    const baseDir = serverConfig.storiesDir || STORIES_DIR;
    const paths = pathForStory(baseDir, slug);
    const storyConfRaw = await loadStoryConfig(paths);
    if (!storyConfRaw) return buildMissing();
    const storyConfig = normalizeStoryConfig(storyConfRaw, serverConfig);
    storyConfig.slug = slug;
    storyConfig.storiesDir = baseDir;

    const outlineResult = await ensureOutline(slug, paths, storyConfig);
    const outline = outlineResult.outline;
    const file = await ensureEpub(slug, paths, outline, storyConfig);
    return buildEpubResponse(fs.createReadStream(file));
}

async function serveCoverImage(slug, serverConfig, method) {
    const baseDir = serverConfig.storiesDir || STORIES_DIR;
    const paths = pathForStory(baseDir, slug);
    const storyConfRaw = await loadStoryConfig(paths);
    if (!storyConfRaw) return buildMissing();
    const pending = jobs.has('cover:' + slug);
    if (await fileExists(paths.cover)) {
        const response = buildImageResponse(await fs.promises.readFile(paths.cover));
        response.headers['Cache-Control'] = 'no-cache';
        return response;
    }
    if (!pending) {
        if (method === 'HEAD') return buildMissing();
        const outline = await loadOutline(paths);
        if (!outline) return buildMissing();
        backgroundGenerateCover(slug, paths, normalizeStoryConfig(storyConfRaw, serverConfig), outline);
    }
    return buildPendingImage();
}

// The story list requests only stored artwork. Never start a paid job here,
// and keep cover.jpg (including its regeneration controls) unchanged.
async function serveListCover(slug, serverConfig, method) {
    const paths = pathForStory(serverConfig.storiesDir || STORIES_DIR, slug);
    const raw = await loadStoryConfig(paths);
    if (!raw) return buildMissing();
    const coverVersion = await getImageVersion(paths.cover);
    if (!coverVersion) return buildMissing();
    const outline = await loadOutline(paths);
    const config = normalizeStoryConfig(raw, serverConfig);
    const modified = await currentVideoTitleCard(paths, bookIntro(outline || {}, config, slug), coverVersion, config);
    const buffer = await fs.promises.readFile(modified || paths.cover);
    const response = buildImageResponse(buffer);
    response.headers['Cache-Control'] = 'no-cache';
    if (method === 'HEAD') response.body = undefined;
    return response;
}

async function getImageVersion(file) {
    try {
        const stat = await fs.promises.stat(file, {bigint: true});
        return stat.ino + '-' + stat.mtimeNs + '-' + stat.size;
    } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
    }
}

async function serveCoverGeneration(slug, serverConfig, method, changes = '') {
    const paths = pathForStory(serverConfig.storiesDir || STORIES_DIR, slug);
    const storyConfRaw = await loadStoryConfig(paths);
    if (!storyConfRaw) return buildMissing();
    const regenerate = method === 'POST';
    const outline = regenerate ? await loadOutline(paths) : null;
    if (regenerate && !outline) return buildMissing();
    if (!regenerate && jobs.has('cover:' + slug)) return buildPendingImage();
    const version = await getImageVersion(paths.cover);
    if (regenerate) {
        if (changes && jobs.has('cover:' + slug)) return buildConflict('Cover generation in progress');
        backgroundGenerateCover(slug, paths, normalizeStoryConfig(storyConfRaw, serverConfig), outline, {regenerate: true, changes});
    }
    return buildImageGenerationResponse(version, regenerate);
}

async function serveCharacterSheetGeneration(slug, filename, serverConfig, method, changes = '') {
    const number = Number(NAMED_CHARACTER_SHEET.exec(filename)?.[1]);
    if (!Number.isSafeInteger(number) || number < 1) return buildMissing();
    const paths = pathForStory(serverConfig.storiesDir || STORIES_DIR, slug);
    const regenerate = method === 'POST';
    if (!await fileExists(paths.config)) return buildMissing();
    const queued = jobs.has('character-sheets:' + slug) || jobs.has('cover:' + slug);
    if (!regenerate && jobs.has(characterSheetJobKey(slug, filename))) return buildPendingImage();
    const file = path.join(paths.charactersDir, filename);
    if (!regenerate) {
        const version = await getImageVersion(file);
        return !version && queued ? buildPendingImage() : buildImageGenerationResponse(version, false);
    }
    const storyConfRaw = await loadStoryConfig(paths);
    const outline = await loadOutline(paths);
    const character = storyCharacters(outline)[number - 1];
    if (!storyConfRaw || !character || filename !== characterSheetFilename(number, character.name)) return buildMissing();
    const version = await getImageVersion(file);
    if (jobs.has(characterSheetJobKey(slug, filename))) {
        if (changes) return buildConflict('Character sheet generation in progress');
    } else {
        ensureCharacterSheet(slug, paths, normalizeStoryConfig(storyConfRaw, serverConfig), outline, character, number,
            {regenerate: true, changes})
            .catch(() => {}); // The generation job logs failures.
    }
    return buildImageGenerationResponse(version, true);
}

async function serveCharacterSheet(slug, filename, serverConfig, method) {
    const legacy = /^([1-9][0-9]*)\.jpg$/.exec(filename);
    if (legacy ? !Number.isSafeInteger(Number(legacy[1])) : !NAMED_CHARACTER_SHEET.test(filename)) {
        return buildMissing();
    }
    const paths = pathForStory(serverConfig.storiesDir || STORIES_DIR, slug);
    if (!await fileExists(paths.config)) return buildMissing();
    const pending = jobs.has(characterSheetJobKey(slug, filename)) || jobs.has('character-sheets:' + slug) || jobs.has('cover:' + slug);
    const file = legacy ? paths.legacyCharacterSheet(Number(legacy[1])) : path.join(paths.charactersDir, filename);
    if (await fileExists(file)) {
        if (method === 'HEAD') return {statusCode: 200, headers: {'Content-Type': 'image/jpeg'}};
        const response = buildImageResponse(await fs.promises.readFile(file));
        response.headers['Cache-Control'] = 'no-cache';
        return response;
    }
    return pending ? buildPendingImage() : buildMissing();
}

async function serveFeed(slug, serverConfig) {
    const baseDir = serverConfig.storiesDir || STORIES_DIR;
    const paths = pathForStory(baseDir, slug);
    const storyConfRaw = await loadStoryConfig(paths);
    if (!storyConfRaw) return buildMissing();
    const storyConfig = normalizeStoryConfig(storyConfRaw, serverConfig);
    storyConfig.slug = slug;
    storyConfig.storiesDir = baseDir;

    const outlineResult = await ensureOutline(slug, paths, storyConfig);
    const outline = outlineResult.outline;
    const lengths = await collectEnclosureLengths(outline, paths);
    return buildFeedResponse(buildFeed(slug, {...outline, language: outline.language || storyConfig.language}, serverConfig.baseUrl, lengths));
}

async function servePlaylist(slug, serverConfig) {
    const baseDir = serverConfig.storiesDir || STORIES_DIR;
    const paths = pathForStory(baseDir, slug);
    const storyConfRaw = await loadStoryConfig(paths);
    if (!storyConfRaw) return buildMissing();
    const storyConfig = normalizeStoryConfig(storyConfRaw, serverConfig);
    storyConfig.slug = slug;
    storyConfig.storiesDir = baseDir;

    const outlineResult = await ensureOutline(slug, paths, storyConfig);
    const outline = outlineResult.outline;
    return buildPlaylistResponse(playlist(outline));
}

function renderChapterImage(slug, index, version, thumbnail = false) {
    const url = '/stories/' + slug + '/chapters/' + index + '.jpg';
    const source = version ? ' src="' + url + '?v=' + version + '"' : '';
    const layout = thumbnail ? 'chapter-image-thumbnail' : 'w-100 mb-3';
    return '<button class="artwork-zoom rounded ' + layout + '" type="button" aria-label="Enlarge illustration for chapter ' +
        index + '"' + (version ? '' : ' hidden') + '><img' + source + ' data-chapter-image="' + url +
        '" data-chapter-index="' + index + '" data-version="' + (version || '') +
        '" alt="Illustration for chapter ' + index + '"></button>';
}

function renderChapterImageButton(index, version) {
    return '<button class="btn btn-outline-secondary btn-sm" type="button" disabled data-chapter-regenerate="' +
        index + '">' + (version ? 'Regenerate image' : 'Generate image') + '</button>';
}

function renderChapterImageStatus(index) {
    return '<p id="chapter-image-status-' + index + '" class="text-muted small mb-0" role="status"></p>';
}

const ARTWORK_DIALOG_HTML = '<dialog id="artwork-dialog" aria-label="Enlarged image">' +
    '<button type="button" aria-label="Close enlarged image"><img alt=""></button></dialog>';

const ARTWORK_ZOOM_CSS = `
    .artwork-zoom{border:0;padding:0;overflow:hidden;cursor:zoom-in;background:transparent}
    .artwork-zoom img{display:block;width:100%;height:auto}
    #artwork-dialog{border:0;padding:0;max-width:100vw;max-height:100dvh;background:transparent;overflow:hidden}
    #artwork-dialog::backdrop{background:rgba(0,0,0,.85)}
    #artwork-dialog button{display:block;border:0;padding:0;background:transparent;cursor:zoom-out}
    #artwork-dialog img{display:block;width:100vw;height:100dvh;object-fit:contain}
    #image-prompt-dialog{width:min(28rem,calc(100% - 2rem));border:0}
    #image-prompt-dialog::backdrop{background:rgba(0,0,0,.4)}
`;

const ARTWORK_ZOOM_SCRIPT = `
    const artworkDialog = document.getElementById('artwork-dialog');
    if (artworkDialog) {
        const enlarged = artworkDialog.querySelector('img');
        artworkDialog.querySelector('button').addEventListener('click', () => artworkDialog.close());
        document.querySelectorAll('.artwork-zoom').forEach(button => {
            button.addEventListener('click', () => {
                const thumbnail = button.querySelector('img');
                enlarged.src = thumbnail.src;
                enlarged.alt = thumbnail.alt;
                artworkDialog.showModal();
            });
        });
    }
`;

const IMAGE_PROMPT_DIALOG_HTML = '<dialog id="image-prompt-dialog" class="rounded shadow p-3" aria-labelledby="image-prompt-title">' +
        '<form method="dialog">' +
        '<h2 id="image-prompt-title" class="h5"></h2>' +
        '<div data-admin-token-field><label for="image-admin-token" class="form-label">Admin token</label>' +
        '<input id="image-admin-token" class="form-control mb-3" type="password" required autocomplete="off"></div>' +
        '<div data-optional-prompt>' +
        '<label for="image-prompt" class="form-label">Additional prompt (optional)</label>' +
        '<textarea id="image-prompt" class="form-control" rows="3" maxlength="' + MAX_IMAGE_CHANGES + '"></textarea></div>' +
        '<div class="d-flex justify-content-end gap-2 mt-3"><button class="btn btn-outline-secondary" type="button" data-cancel>Cancel</button>' +
        '<button class="btn btn-primary" type="submit">Generate</button></div></form></dialog>';

const IMAGE_PROMPT_DIALOG_SCRIPT = `
    const promptDialog = document.getElementById('image-prompt-dialog');
    const promptInput = promptDialog?.querySelector('textarea');
    const adminInput = promptDialog?.querySelector('input[type="password"]');
    let savedAdminToken;
    let confirmPrompt;
    function openAdminDialog(title, draft, submit, buttonLabel = 'Generate', tokenLabel = 'Admin token') {
        promptDialog.querySelector('h2').textContent = title;
        promptDialog.querySelector('[type="submit"]').textContent = buttonLabel;
        adminInput.labels[0].textContent = tokenLabel;
        promptDialog.querySelector('[data-optional-prompt]').hidden = draft === null;
        promptInput.value = draft ?? '';
        savedAdminToken = storyAdminToken.get();
        adminInput.closest('[data-admin-token-field]').hidden = Boolean(savedAdminToken);
        adminInput.disabled = Boolean(savedAdminToken);
        adminInput.value = '';
        confirmPrompt = submit;
        promptDialog.showModal();
    }
    if (promptDialog) {
        promptDialog.querySelector('[data-cancel]').addEventListener('click', () => promptDialog.close());
        promptDialog.addEventListener('close', () => { adminInput.value = ''; });
        promptDialog.querySelector('form').addEventListener('submit', event => {
            event.preventDefault();
            const token = savedAdminToken || adminInput.value.trim();
            if (!token) {
                adminInput.value = '';
                adminInput.reportValidity();
                return;
            }
            const changes = promptInput.value;
            promptDialog.close();
            confirmPrompt(token, changes);
        });
    }
`;

const CHAPTER_IMAGE_SCRIPT = `
    function loadChapterImages(openAdminDialog) {
        const chapters = [...document.querySelectorAll('button[data-chapter-regenerate]')].map(button => {
            const index = Number(button.dataset.chapterRegenerate);
            return {
                index,
                button,
                image: document.querySelector('img[data-chapter-index="' + index + '"]'),
                status: document.getElementById('chapter-image-status-' + index),
                draft: ''
            };
        });
        if (!chapters.length) return;
        const batchButton = document.getElementById('generate-chapter-images');
        const batchStatus = document.getElementById('chapter-image-status');
        const endpoint = '/stories/' + slug + '/chapter-image-generation';
        const localStatus = batchStatus || chapters[0].status;
        const buttons = chapters.map(chapter => chapter.button);
        if (batchButton) buttons.push(batchButton);

        function setBusy(busy) {
            buttons.forEach(button => { button.disabled = busy; });
        }

        async function poll(request) {
            try {
                const response = await fetch(endpoint, {cache: 'no-store'});
                if (!response.ok) throw new Error('Chapter image status unavailable');
                const {pending, versions} = await response.json();
                const pendingChapters = new Set(pending);
                await Promise.all(chapters.map(async chapter => {
                    const {index, image, button, status} = chapter;
                    const version = versions[index];
                    status.textContent = pendingChapters.has(index) ? 'Generating chapter image…' : '';
                    if (!version || version === image.dataset.version) return;
                    const replacement = new Image();
                    replacement.src = image.dataset.chapterImage + '?v=' + encodeURIComponent(version);
                    try {
                        await replacement.decode();
                    } catch (error) {
                        status.textContent = 'Could not load the updated image.';
                        return;
                    }
                    image.src = replacement.src;
                    image.dataset.version = version;
                    image.closest('button').hidden = false;
                    button.textContent = 'Regenerate image';
                }));
                if (batchStatus) batchStatus.textContent = pending.length ? 'Generating chapter images…' : '';
                if (pending.length) {
                    if (!batchStatus && !pendingChapters.has(chapters[0].index) && !localStatus.textContent) {
                        localStatus.textContent = 'Another chapter image is being generated…';
                    }
                    setTimeout(() => poll(request), 4000);
                    return;
                }
                if (request) {
                    const unchanged = request.previous.some(([chapter, version]) => chapter.image.dataset.version === version);
                    if (unchanged) request.status.textContent = request.chapter
                        ? 'Could not update the chapter image.' : 'Some chapter images could not be updated.';
                    else if (request.chapter) request.chapter.draft = '';
                }
                if (batchButton && chapters.every(chapter => chapter.image.dataset.version)) {
                    batchButton.textContent = 'Regenerate chapter images';
                }
            } catch (error) {
                (request?.status || localStatus).textContent = 'Could not load chapter image status.';
            }
            setBusy(false);
        }

        async function generate(token, chapter, changes = '') {
            setBusy(true);
            const status = chapter ? chapter.status : batchStatus;
            status.textContent = chapter ? 'Generating chapter image…' : 'Generating chapter images…';
            const targets = chapter ? [chapter] : chapters;
            const request = {status, chapter, previous: targets.map(target => [target, target.image.dataset.version])};
            try {
                const options = {
                    method: 'POST',
                    headers: {
                        'X-Story-Action': chapter ? 'regenerate-chapter-image' : 'generate-chapter-images',
                        'X-Story-Admin-Token': token
                    },
                    credentials: 'omit',
                    redirect: 'error'
                };
                if (chapter) chapter.draft = changes;
                if (changes.trim()) {
                    options.headers['Content-Type'] = 'application/json';
                    options.body = JSON.stringify({changes: changes.trim()});
                }
                const response = await fetch(chapter ? endpoint + '/' + chapter.index : endpoint, options);
                storyAdminToken.update(response, token);
                if ([401, 403, 409].includes(response.status)) {
                    status.textContent = await response.text();
                    setBusy(false);
                    return;
                }
                if (response.status !== 202) throw new Error('Chapter image generation was not accepted');
                await poll(request);
            } catch (error) {
                status.textContent = 'Could not start chapter image generation.';
                setBusy(false);
            }
        }
        batchButton?.addEventListener('click', () => openAdminDialog(batchButton.textContent, null, token => generate(token, null)));
        chapters.forEach(chapter => {
            chapter.button.addEventListener('click', () => openAdminDialog(
                chapter.button.textContent + ' for chapter ' + chapter.index, chapter.draft,
                (token, changes) => generate(token, chapter, changes)
            ));
        });
        poll();
    }
`;

const STORY_SHELL_CSS = `
    :root{--ink:#28271f;--soft-ink:#625c50;--paper:#f8f5ee;--card:#fffdf8;--line:#e6ded1;--accent:#355746}
    body{background:var(--paper);color:var(--ink)}
    .story-page{width:min(72rem,100%);margin-inline:auto;padding:clamp(.65rem,3vw,2.4rem)}
    .story-heading{font:500 clamp(2.2rem,5vw,4.2rem)/1.04 Georgia,serif;letter-spacing:-.035em;margin:0;overflow-wrap:anywhere}
    .story-section-title{font:500 clamp(1.7rem,3vw,2.35rem)/1.14 Georgia,serif;margin:0 0 1rem}
    .story-muted{color:var(--soft-ink)}
    .story-primary{color:#fff;background:var(--accent);border:1px solid var(--accent)}
    .story-primary:hover,.story-primary:focus-visible{color:#fff;background:#294737;border-color:#294737}
    .story-secondary{color:var(--accent);background:var(--card);border:1px solid #c9c4b8}
    .story-secondary:hover,.story-secondary:focus-visible{color:#20382c;background:#eef0e7;border-color:#8c9c8c}
    .story-link{color:var(--accent);text-underline-offset:.18em}
    .story-links{display:flex;flex-wrap:wrap;align-items:center;gap:.55rem .85rem}
`;

const STORY_DETAIL_CSS = `
    .story-back{display:inline-block;margin-bottom:1rem}
    .story-hero{display:grid;grid-template-areas:'heading' 'cover' 'synopsis' 'actions';gap:1rem;padding:clamp(1rem,3vw,2rem);background:var(--card);border:1px solid var(--line);border-radius:1.2rem}
    .story-hero-heading{grid-area:heading}.story-hero-artwork{grid-area:cover}.story-synopsis{grid-area:synopsis}.story-actions{grid-area:actions}
    .story-hero-artwork{align-self:center;min-width:0}
    .story-subtitle{margin:.65rem 0 0;color:var(--soft-ink);font:italic 1.25rem/1.35 Georgia,serif}
    .story-synopsis{margin:0;max-width:62ch;line-height:1.6}
    .story-cover,.character-sheet{width:100%;border-radius:.5rem}
    .story-cover{box-shadow:0 .6rem 1.2rem #3b2b2322}
    .story-tools{margin:1rem 0 0;padding-top:.7rem;border-top:1px solid var(--line)}
    .story-tools summary{width:fit-content;color:var(--accent);cursor:pointer}
    .story-tools .story-links{margin:.8rem 0}
    .story-page [role=status]:empty{display:none}
    .story-section{margin-top:clamp(1.8rem,5vw,3rem)}
    .chapter-list{list-style:none;padding:0;display:grid;gap:1rem}
    .chapter-card,.character-card{background:var(--card);border:1px solid var(--line);border-radius:.9rem;overflow-wrap:anywhere}
    .chapter-card{display:flex;flex-direction:column;gap:clamp(.9rem,2.5vw,1.5rem);padding:clamp(.75rem,2vw,1.1rem)}
    .chapter-image-thumbnail{width:100%;max-width:24rem;align-self:start}
    .chapter-content{align-self:center;width:100%;min-width:0}
    .chapter-number{font-size:.8rem;letter-spacing:.07em;text-transform:uppercase;color:var(--soft-ink);margin:0 0 .28rem}
    .chapter-title,.character-name{font:500 1.45rem/1.2 Georgia,serif;margin:0 0 .55rem}
    .chapter-summary{color:var(--soft-ink);margin:0 0 .75rem;max-width:58ch}
    .character-list{display:grid;gap:1rem}
    .character-card{display:flex;flex-direction:column;align-items:flex-start;gap:clamp(.9rem,2.5vw,1.5rem);padding:clamp(.75rem,2vw,1.1rem)}
    .character-card .character-sheet{width:min(24rem,100%);flex-shrink:0}
    .character-copy{flex:1;min-width:0;max-width:65ch}
    .character-card p{line-height:1.5;margin:0 0 .65rem}
    .character-card [data-image-status]{margin:.35rem 0 0}
    @media(min-width:48rem){
        .story-hero.with-cover{grid-template-columns:minmax(0,1.3fr) minmax(0,1fr);grid-template-areas:'heading cover' 'synopsis cover' 'actions cover';column-gap:2rem}
        .chapter-card{flex-direction:row}.chapter-image-thumbnail{width:min(43%,24rem);flex-shrink:0}
        .character-card{flex-direction:row}.character-card .character-sheet{width:min(43%,24rem)}
    }
`;

function detailTooltipAttributes(text, customClass = '') {
    if (!text) return '';
    return ' tabindex="0" data-bs-title="' + xmlEscape(text) + '"' +
        (customClass ? ' data-bs-custom-class="' + xmlEscape(customClass) + '"' : '');
}

function buildIndexHtml(slug, config, outline, coverVersion, characters, chapterImages, baseUrl, nonce, exportProtected) {
    var safeSlug = xmlEscape(slug);
    var base = (baseUrl || '').replace(/\/+$/, '');
    var coverPath = '/stories/' + safeSlug + '/cover.jpg';
    var coverUrl = base ? (base + coverPath) : coverPath;
    const hasCover = Boolean(coverVersion);
    const storyPath = '/stories/' + safeSlug;
    const storyTitle = xmlEscape(outline?.title || config.title || slug);
    const storyDetails = outline?.storyDetails || config.storyDetails;
    const conceptDisclosure = BookOutline.conceptDisclosure({...BookOutline.readConcept(config), ...outline}, xmlEscape);
    const subtitle = xmlEscape(outline?.subtitle || '');
    const description = outline?.description || config.description;
    const synopsis = xmlEscape(description || config.storyIdea || '');
    var chapterSection = '';
    if (outline && outline.chapters && outline.chapters.length) {
        var items = '';
        for (var i = 0; i < outline.chapters.length; i++) {
            var idx = i + 1;
            var chapter = outline.chapters[i];
            var padded = String(idx).padStart(3, '0');
            var title = chapter.chaptertitle || chapter.title || ('Chapter ' + idx);
            var desc = chapter.chaptershortdescription || chapter.chapterdetails || '';
            var mdLink = '/stories/' + slug + '/chapters/' + idx + '.md';
            var htmlLink = '/stories/' + slug + '/chapters/' + idx + '.html';
            var audioLink = '/stories/' + slug + '/audio/' + padded + '.mp3';
            items += '<li class="chapter-card">' +
                renderChapterImage(safeSlug, idx, chapterImages[i], true) +
                '<div class="chapter-content"><p class="chapter-number">Chapter ' + idx + '</p>' +
                '<h3 class="chapter-title">' + xmlEscape(title) + '</h3>' +
                (desc ? '<p class="chapter-summary"' + detailTooltipAttributes(chapter.chaptershortdescription && chapter.chapterdetails) +
                    '>' + xmlEscape(desc) + '</p>' : '') +
                '<div class="story-links">' +
                '<a class="btn story-secondary btn-sm" href="' + xmlEscape(htmlLink) + '">Read chapter</a>' +
                '<a class="story-link small" href="' + xmlEscape(audioLink) + '">Audio (MP3)</a>' +
                '<a class="story-link small" href="' + xmlEscape(mdLink) + '">Markdown</a>' +
                renderChapterImageButton(idx, chapterImages[i]) +
                '</div>' + renderChapterImageStatus(idx) + '</div></li>';
        }
        chapterSection = '<section class="story-section" id="chapters" aria-labelledby="chapters-heading">' +
            '<h2 class="story-section-title" id="chapters-heading">Chapters</h2><ol class="chapter-list">' + items + '</ol></section>';
    }

    const charactersHtml = characters.length ? '<section class="story-section" id="characters" aria-labelledby="characters-heading">' +
        '<h2 class="story-section-title" id="characters-heading">Characters</h2><div class="character-list">' + characters.map((character, index) => {
        const name = xmlEscape(character.name || 'Character ' + (index + 1));
        const sheetUrl = '/stories/' + safeSlug + '/characters/' + characterSheetFilename(index + 1, character.name);
        const previewVersion = character.version || character.portraitVersion;
        const previewUrl = character.version ? sheetUrl : '/stories/' + safeSlug + '/characters/' + (index + 1) + '.jpg';
        const source = previewVersion ? ' src="' + previewUrl + '?v=' + previewVersion + '"' : '';
        return '<article class="character-card"' + detailTooltipAttributes(character.characterDetails) +
            ' data-image-generation="' + sheetUrl + '/generation"' +
            ' data-image-path="' + sheetUrl + '" data-image-kind="character sheet" data-action="regenerate-character-sheet">' +
            '<button class="artwork-zoom character-sheet" type="button" aria-label="Enlarge character sheet for ' + name + '"' +
            (previewVersion ? '' : ' hidden') + '><img' + source + ' alt="Character sheet for ' + name + '"></button>' +
            '<div class="character-copy"><h3 class="character-name">' + name + '</h3>' +
            (character.description ? '<p>' + xmlEscape(character.description) + '</p>' : '') +
            '<button class="btn story-secondary btn-sm" type="button" disabled data-regenerate-image data-version="' +
            (character.version || '') + '" aria-label="Regenerate character sheet for ' + name + '">Regenerate character sheet</button>' +
            '<p class="story-muted small" role="status" data-image-status>' + (character.version ? '' : 'Generating character sheet…') + '</p></div></article>';
    }).join('') + '</div></section>' : '';

    var storyIdea = xmlEscape(config.storyIdea || '');
    var language = xmlEscape(config.language || '');
    var hasOutline = !!outline;
    var outlineBtn = '';
    if (!hasOutline) {
        outlineBtn = '<button id="generate-btn" class="btn story-primary" type="button">Generate outline</button>';
    }

    var coverHtml = '';
    if (hasCover || hasOutline) {
        const imageSource = hasCover ? 'src="' + coverPath + '?v=' + coverVersion + '"' : '';
        coverHtml = '<div class="story-hero-artwork"><button class="artwork-zoom story-cover" type="button" aria-label="Enlarge book cover"' +
            (hasCover ? '' : ' hidden') + '><img ' + imageSource + ' alt="Book cover"></button>';
        coverHtml += '</div>';
    }
    const coverControls = hasOutline ?
        '<button class="btn story-secondary btn-sm" type="button" data-regenerate-image data-version="' + (coverVersion || '') + '" disabled>' +
        (hasCover ? 'Regenerate cover' : 'Generate cover') + '</button>' : '';
    const coverStatus = hasOutline ? '<p class="text-muted small mb-0" role="status" data-image-status>' +
        (hasCover ? '' : 'Generating cover…') + '</p>' : '';
    const coverGeneration = hasOutline ? ' data-image-generation="/stories/' + safeSlug + '/cover-generation"' +
        ' data-image-path="' + coverPath + '" data-image-kind="cover" data-action="regenerate-cover"' : '';
    const artworkDialog = coverHtml ? ARTWORK_DIALOG_HTML : '';
    const chapterControls = chapterImages.length ? '<button id="generate-chapter-images" class="btn story-secondary btn-sm" type="button" disabled>' +
        (chapterImages.every(Boolean) ? 'Regenerate chapter images' : 'Generate chapter images') + '</button>' : '';
    const promptDialog = hasOutline || exportProtected ? IMAGE_PROMPT_DIALOG_HTML : '';
    const exportLink = exportProtected
        ? '<button id="export-story-json" class="btn btn-link story-link p-0 small" type="button">Download story JSON</button>'
        : '<a class="story-link" href="' + storyPath + '/export.json" download="' + safeSlug + '.json">Download story JSON</a>';

    var socialMeta = '';
    if (hasCover) {
        var metaTitle = storyTitle;
        var metaDesc = xmlEscape((outline && (outline.description || outline.subtitle)) || config.storyIdea || '');
        var pageUrl = base ? (base + '/stories/' + safeSlug + '/index.html') : ('/stories/' + safeSlug + '/index.html');
        socialMeta =
            '<meta property="og:title" content="' + metaTitle + '">' +
            '<meta property="og:description" content="' + metaDesc + '">' +
            '<meta property="og:type" content="book">' +
            '<meta property="og:image" content="' + xmlEscape(coverUrl) + '">' +
            '<meta property="og:url" content="' + xmlEscape(pageUrl) + '">' +
            '<meta name="twitter:card" content="summary_large_image">' +
            '<meta name="twitter:title" content="' + metaTitle + '">' +
            '<meta name="twitter:description" content="' + metaDesc + '">' +
            '<meta name="twitter:image" content="' + xmlEscape(coverUrl) + '">';
    }

    return '<!doctype html><html lang="en"><head>' +
        '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<title>' + storyTitle + '</title>' +
        socialMeta +
        '<link rel="alternate" type="application/rss+xml" title="RSS feed for ' + xmlEscape(config.title || slug) + '" href="/stories/' + safeSlug + '/feed.rss">' +
        '<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.2/dist/css/bootstrap.min.css">' +
        '<link rel="stylesheet" href="/weaver/detail-tooltips.css?v=story-details-height-1">' +
        '<style>' + STORY_SHELL_CSS + STORY_DETAIL_CSS + ARTWORK_ZOOM_CSS + '</style>' +
        '</head><body>' +
        '<main class="story-page">' +
        '<a class="story-link story-back" href="/storyindex.html">&larr; All stories</a>' +
        '<header class="story-hero' + (hasCover ? ' with-cover' : '') + '"' + coverGeneration + '>' +
        '<div class="story-hero-heading"><h1 class="story-heading">' + storyTitle + '</h1>' +
        (subtitle ? '<p class="story-subtitle">' + subtitle + '</p>' : '') + '</div>' +
        coverHtml +
        (synopsis || storyDetails || conceptDisclosure ? '<div class="story-synopsis">' +
            (synopsis ? '<p class="' + (storyDetails || conceptDisclosure ? 'mb-2' : 'mb-0') + '"' +
                detailTooltipAttributes(description && storyDetails, 'story-details-tooltip') + '>' + synopsis + '</p>' : '') +
            (storyDetails ? '<details><summary>Full story details</summary><div class="story-details-text">' +
                xmlEscape(storyDetails) + '</div></details>' : '') +
            conceptDisclosure + '</div>' : '') +
        '<div class="story-actions"><nav class="story-links" aria-label="Story navigation">' +
        (chapterSection ? '<a class="btn story-primary" href="#chapters">Chapters</a>' +
            '<a class="btn story-secondary" href="' + storyPath + '/' + safeSlug + '.epub">Download EPUB</a>' : outlineBtn) +
        (characters.length ? '<a class="story-link" href="#characters">Characters</a>' : '') +
        '</nav>' +
        coverStatus +
        (chapterControls ? '<p id="chapter-image-status" class="text-muted small mb-0" role="status"></p>' : '') +
        '<p id="status" class="story-muted small" role="status"></p>' +
        '<details class="story-tools"><summary>Story tools</summary>' +
        (hasOutline ? '<div class="story-links">' + coverControls + chapterControls + '</div>' : '') +
        '<div class="story-links small">' + exportLink +
        (hasOutline ?
            '<a class="story-link" href="' + storyPath + '/feed.rss">RSS feed</a>' +
            '<a class="story-link" href="' + storyPath + '/audio/000.mp3">Introduction (MP3)</a>' +
            '<a class="story-link" href="' + storyPath + '/audio/' + safeSlug + '.m3u">Playlist</a>' +
            '<a class="story-link" href="' + storyPath + '/audio/' + safeSlug + '.zip">Download all audio</a>' +
            (chapterSection ? '<a class="story-link" href="' + storyPath + '/' + safeSlug + '.mp4" target="_blank" rel="noopener">Play video (MP4)</a>' +
                '<a class="story-link" href="' + storyPath + '/' + safeSlug + '-kapitel.txt">YouTube chapters</a>' +
                (config.subtitlePython ? '<a class="story-link" href="' + storyPath + '/' + safeSlug + '.srt">Download subtitles (SRT)</a>' : '') : '') : '') +
        '</div>' +
        (language ? '<p class="story-muted small mb-1">Language: ' + language + '</p>' : '') +
        (storyIdea && outline?.description ? '<p class="story-muted small mb-0">Story idea: ' + storyIdea + '</p>' : '') +
        '</details>' +
        '</div></header>' +
        chapterSection +
        charactersHtml +
        '</main>' +
        artworkDialog +
        promptDialog +
        '<script nonce="' + nonce + '" src="https://cdn.jsdelivr.net/npm/bootstrap@5.3.2/dist/js/bootstrap.bundle.min.js"' +
        ' integrity="sha384-C6RzsynM9kWDrMNeT87bh95OGNyZPhcTNXj1NW7RuBCsyN/o0jlpcV8Qyq46cDfL" crossorigin="anonymous"></script>' +
        '<script nonce="' + nonce + '" src="/weaver/detail-tooltips.js?v=story-details-height-2"></script>' +
        '<script nonce="' + nonce + '" src="/weaver/admin-token.js"></script>' +
        '<script nonce="' + nonce + '">' +
        '(function(){' +
        'var slug="' + safeSlug + '";' +
        'var btn=document.getElementById("generate-btn");' +
        'var statusEl=document.getElementById("status");' +
        'function setStatus(msg,cls){statusEl.textContent=msg;statusEl.className="mb-3 "+(cls||"text-muted small");}' +
        'function poll(){setStatus("Generating outline...","text-info");fetch("/stories/"+slug+"/outline.json").then(function(r){if(r.status===200){r.json().then(function(){location.reload();});return;}if(r.status===202){setTimeout(poll,1500);return;}setStatus("Failed: "+r.status+" "+r.statusText,"text-danger");}).catch(function(e){setStatus("Error: "+e.message,"text-danger");});}' +
        'if(btn){btn.addEventListener("click",function(){poll();});}' +
        IMAGE_PROMPT_DIALOG_SCRIPT +
        `const exportButton = document.getElementById('export-story-json');
        async function downloadStory(token, savedAdmin = false) {
            exportButton.disabled = true;
            setStatus('Preparing story JSON…');
            try {
                const response = await fetch('/stories/' + slug + '/export.json', {
                    headers: savedAdmin
                        ? {'X-Story-Admin-Token': token}
                        : {'X-Story-Admin-Token': token, 'X-Story-Import-Token': token},
                    credentials: 'omit',
                    redirect: 'error'
                });
                if (savedAdmin || response.headers.get('X-Story-Admin-Authorized') === 'true') {
                    storyAdminToken.update(response, token);
                }
                if (!response.ok) throw new Error(response.status === 401
                    ? 'The server rejected the key.' : 'Could not download the story JSON.');
                const url = URL.createObjectURL(await response.blob());
                const link = document.createElement('a');
                link.href = url;
                link.download = slug + '.json';
                document.body.append(link);
                link.click();
                link.remove();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
                setStatus('');
            } catch (error) {
                setStatus(error.message, 'text-danger');
            } finally {
                exportButton.disabled = false;
            }
        }
        exportButton?.addEventListener('click', () => {
            const token = storyAdminToken.get();
            if (token) downloadStory(token, true);
            else openAdminDialog('Download story JSON', null, key => downloadStory(key), 'Download', 'Server key or admin token');
        });
        document.querySelectorAll('[data-image-generation]').forEach(container => {
            const regenerate = container.querySelector('[data-regenerate-image]');
            const preview = container.querySelector('.artwork-zoom');
            const image = preview.querySelector('img');
            const status = container.querySelector('[data-image-status]');
            const {imageGeneration, imagePath, imageKind, action} = container.dataset;
            let displayedVersion = regenerate.dataset.version || null;
            let draft = '';

            async function pollImage(previousVersion, waitingForImage = false) {
                try {
                    const response = await fetch(imageGeneration, {cache: 'no-store'});
                    if (response.status === 202) {
                        regenerate.disabled = true;
                        status.textContent = 'Generating ' + imageKind + '…';
                        setTimeout(() => pollImage(previousVersion, true), 2000);
                        return;
                    }
                    if (!response.ok) throw new Error('Image status unavailable');
                    const {version} = await response.json();
                    if (version && version !== displayedVersion) {
                        const replacement = new Image();
                        replacement.src = imagePath + '?v=' + encodeURIComponent(version);
                        await replacement.decode();
                        image.src = replacement.src;
                        preview.hidden = false;
                        if (imageKind === 'cover') container.classList.add('with-cover');
                        regenerate.textContent = 'Regenerate ' + imageKind;
                        displayedVersion = version;
                    }
                    if (waitingForImage && version === previousVersion) {
                        status.textContent = 'Could not generate the ' + imageKind + '. Try again.';
                    } else {
                        status.textContent = version ? '' : 'No ' + imageKind + ' available.';
                        if (waitingForImage && version) draft = '';
                    }
                } catch (error) {
                    status.textContent = 'Could not load the ' + imageKind + '. Try again.';
                }
                regenerate.disabled = false;
            }

            async function requestImage(token, changes) {
                draft = changes;
                regenerate.disabled = true;
                status.textContent = 'Generating ' + imageKind + '…';
                try {
                    const options = {
                        method: 'POST',
                        headers: {'X-Story-Action': action, 'X-Story-Admin-Token': token},
                        credentials: 'omit',
                        redirect: 'error'
                    };
                    if (changes.trim()) {
                        options.headers['Content-Type'] = 'application/json';
                        options.body = JSON.stringify({changes: changes.trim()});
                    }
                    const response = await fetch(imageGeneration, options);
                    storyAdminToken.update(response, token);
                    if ([401, 403].includes(response.status)) {
                        status.textContent = await response.text();
                        regenerate.disabled = false;
                        return;
                    }
                    if (response.status === 409) {
                        status.textContent = 'The ' + imageKind + ' is already being generated. Your prompt is saved for a retry.';
                        regenerate.disabled = false;
                        return;
                    }
                    if (response.status !== 202) throw new Error('Image generation was not accepted');
                    const {version} = await response.json();
                    await pollImage(version, true);
                } catch (error) {
                    status.textContent = 'Could not start ' + imageKind + ' generation. Try again.';
                    regenerate.disabled = false;
                }
            }
            regenerate.addEventListener('click', () => {
                openAdminDialog(regenerate.getAttribute('aria-label') || regenerate.textContent, draft, requestImage);
            });
            pollImage(displayedVersion);
        });` + ARTWORK_ZOOM_SCRIPT + CHAPTER_IMAGE_SCRIPT +
        'loadChapterImages(openAdminDialog);' +
        '})();' +
        '</script>' +
        '</body></html>';
}

function buildChapterHtml(slug, chapterIndex, imageVersion, nonce) {
    var safeSlug = xmlEscape(slug);
    var idx = chapterIndex;
    var prev = idx > 1 ? '<a class="btn btn-outline-primary me-2" href="/stories/' + safeSlug + '/chapters/' + (idx - 1) + '.html">&laquo; Previous</a>' : '';
    var next = '<a class="btn btn-outline-primary" id="next-link" href="#">Next &raquo;</a>';

    return '<!doctype html><html lang="en"><head>' +
        '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<title>Chapter ' + idx + '</title>' +
        '<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.2/dist/css/bootstrap.min.css">' +
        '<script nonce="' + nonce + '" src="https://cdn.jsdelivr.net/npm/marked/marked.min.js"></script>' +
        '<script nonce="' + nonce + '" src="/weaver/chapter-body.js"></script>' +
        '<script nonce="' + nonce + '" src="/weaver/admin-token.js"></script>' +
        '<style>body{background:#f8fafc;} .card-soft{border:0;border-radius:16px;box-shadow:0 10px 30px rgba(0,0,0,0.08);} .chapter-body h1{font-size:1.6rem;margin-bottom:1rem;} .chapter-body p{line-height:1.7;}' +
        '.chapter-description{margin:1em 8%;font:italic 1.05rem/1.6 sans-serif;white-space:pre-line}' +
        ARTWORK_ZOOM_CSS + '</style>' +
        '</head><body>' +
        '<div class="container py-4">' +
        '<div class="mb-3"><a class="btn btn-outline-secondary btn-sm" href="/stories/' + safeSlug + '/index.html">&larr; Back to story</a></div>' +
        '<div class="card card-soft p-4" style="background-color:#fffaf5;">' +
        '<div class="d-flex justify-content-between flex-wrap align-items-center mb-3">' +
        '<div><div class="text-muted small">Story: ' + safeSlug + '</div><h1 class="h4 mb-0" id="chapter-title">Chapter ' + idx + '</h1></div>' +
        '<div class="d-flex align-items-center">' + prev + next + '</div>' +
        '</div>' +
        '<div id="status" class="text-muted mb-2 small">Loading chapter...</div>' +
        '<div class="mb-3">' + renderChapterImage(safeSlug, idx, imageVersion) +
        renderChapterImageButton(idx, imageVersion) + renderChapterImageStatus(idx) + '</div>' +
        '<blockquote id="chapter-description" class="chapter-description" hidden></blockquote>' +
        '<div id="chapter-content" class="chapter-body"></div>' +
        '</div>' +
        '</div>' +
        ARTWORK_DIALOG_HTML + IMAGE_PROMPT_DIALOG_HTML +
        '<script nonce="' + nonce + '">' +
        '(function(){' +
        'var slug="' + safeSlug + '";' +
        'var idx=' + idx + ';' +
        'var statusEl=document.getElementById("status");' +
        'var titleEl=document.getElementById("chapter-title");' +
        'var contentEl=document.getElementById("chapter-content");' +
        'var nextLink=document.getElementById("next-link");' +
        'function setStatus(msg,cls){statusEl.textContent=msg;statusEl.className="mb-2 small "+(cls||"text-muted");}' +
        'function loadOutline(){return fetch("/stories/"+slug+"/outline.json").then(function(r){if(r.status===200)return r.json();if(r.status===202){setStatus("Generating outline...","text-info");return new Promise(function(res){setTimeout(function(){loadOutline().then(res);},1500);});}throw new Error("Failed to load outline: "+r.status);});}' +
        'function updateNav(outline){if(!outline||!outline.chapters)return;var total=outline.chapters.length; if(idx>=total) {nextLink.classList.add("disabled"); nextLink.href="#";} else {nextLink.classList.remove("disabled"); nextLink.href="/stories/"+slug+"/chapters/"+(idx+1)+".html";} var ch=outline.chapters[idx-1]; if(ch){titleEl.textContent="Chapter "+idx+": "+(ch.chaptertitle||ch.title||"");}}' +
        'function loadMarkdown(){setStatus("Generating chapter content...","text-info");return fetch("/stories/"+slug+"/chapters/"+idx+".md").then(function(r){if(r.status===200)return r.text();if(r.status===202){setStatus("Chapter is being generated...","text-info");return new Promise(function(res){setTimeout(function(){loadMarkdown().then(res);},1500);});}throw new Error("Failed to load chapter: "+r.status);});}' +
        IMAGE_PROMPT_DIALOG_SCRIPT + ARTWORK_ZOOM_SCRIPT + CHAPTER_IMAGE_SCRIPT +
        `const outlineLoading = loadOutline().then(outline => {
            updateNav(outline);
            loadChapterImages(openAdminDialog);
            return outline;
        }).catch(() => null);
        Promise.all([outlineLoading, loadMarkdown()]).then(([outline, markdown]) => {
            const chapter = outline?.chapters?.[idx - 1];
            const description = chapter?.chaptershortdescription || chapter?.description || '';
            const quote = document.getElementById('chapter-description');
            quote.textContent = description;
            quote.hidden = !description.trim();
            const title = chapter?.chaptertitle || chapter?.title || 'Chapter ' + idx;
            setStatus('', 'text-muted');
            contentEl.innerHTML = marked.parse(chapter ? normalizeChapterBody(markdown, title, description) : markdown);
        }).catch(error => setStatus(error.message, 'text-danger'));` +
        '})();' +
        '</script>' +
        '</body></html>';
}

async function listStories(baseDir) {
    const stories = [];
    let dirEntries;
    try {
        dirEntries = await fs.promises.readdir(baseDir, {withFileTypes: true});
    } catch (e) {
        return stories;
    }

    for (var i = 0; i < dirEntries.length; i++) {
        const entry = dirEntries[i];
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const slug = entry.name;
        const p = pathForStory(baseDir, slug);
        const hasConfig = await fileExists(p.config);
        if (!hasConfig) continue;
        let conf = {};
        try {
            conf = await readJsonFile(p.config);
        } catch (e) {
            conf = {};
        }
        const outline = await loadOutline(p).catch(() => null);
        stories.push({
            slug: slug,
            title: outline?.title || conf.title || slug,
            subtitle: outline?.subtitle || conf.subtitle || '',
            coverReady: await fileExists(p.cover),
            outlineReady: Boolean(outline)
        });
    }
    return stories;
}

function buildStoryListHtml(stories) {
    const cards = stories.map(story => {
        const url = '/stories/' + xmlEscape(story.slug);
        // Request only saved covers. A request for missing artwork can start generation.
        const cover = story.coverReady ? '<img loading="lazy" decoding="async" alt="" src="' + url + '/list-cover.jpg">' : '';
        return '<article class="library-card"><a class="library-book" href="' + url + '/index.html">' +
            '<div class="library-jacket' + (cover ? '' : ' library-jacket-empty') + '">' + cover + '</div>' +
            '<div class="library-copy"><h2>' + xmlEscape(story.title) + '</h2>' +
            (story.subtitle ? '<p class="library-subtitle">' + xmlEscape(story.subtitle) + '</p>' : '') +
            (!story.outlineReady ? '<p class="library-draft">Outline pending</p>' : '') +
            '</div></a></article>';
    }).join('');

    return '<!doctype html><html lang="en"><head>' +
        '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<title>Story Index</title>' +
        '<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.2/dist/css/bootstrap.min.css">' +
        '<style>' + STORY_SHELL_CSS + `
            .library-header{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:1rem;margin-bottom:clamp(1rem,3vw,2rem)}
            .library-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,17rem),1fr));gap:clamp(1rem,3vw,1.8rem)}
            .library-card{min-width:0;background:var(--card);border:1px solid var(--line);border-radius:1rem}
            .library-book{display:block;height:100%;padding:1rem;color:var(--ink);text-decoration:none;border-radius:inherit}
            .library-book:hover,.library-book:focus-visible{color:var(--accent);outline:2px solid #627e6b;outline-offset:3px}
            .library-jacket{position:relative;display:grid;isolation:isolate;aspect-ratio:3/2;margin:0 .45rem .9rem 0;border-radius:.2rem .55rem .55rem .2rem;background:#3d4c40;box-shadow:.26rem .28rem 0 #e7dbc8,.43rem .47rem 0 #c9b9a2,.5rem .7rem .75rem #3929182b}
            .library-jacket img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;border-radius:inherit}
            .library-jacket::after{content:'';position:absolute;inset:0 auto 0 0;width:.7rem;border-radius:.2rem 0 0 .2rem;background:linear-gradient(90deg,#1819136b,#fff8e83b,#18191331);pointer-events:none}
            .library-jacket-empty{background:linear-gradient(145deg,#596858,#354539)}
            .library-copy h2{font:500 1.55rem/1.16 Georgia,serif;margin:0 0 .45rem;overflow-wrap:anywhere}
            .library-subtitle{margin:0 0 .5rem;color:var(--soft-ink);font:italic 1.05rem/1.35 Georgia,serif;overflow-wrap:anywhere}
            .library-draft{margin:.65rem 0 0;color:var(--soft-ink);font-size:.85rem;overflow-wrap:anywhere}
        ` + '</style>' +
        '</head><body>' +
        '<main class="story-page"><header class="library-header"><h1 class="story-heading">Stories</h1>' +
        '<a class="btn story-primary" href="/weaver/">Open Dreamweaver</a></header>' +
        (cards ? '<div class="library-grid">' + cards + '</div>' : '<p class="story-muted">No stories available yet.</p>') +
        '</main>' +
        '</body></html>';
}

async function serveStoryIndex(slug, serverConfig) {
    const baseDir = serverConfig.storiesDir || STORIES_DIR;
    const paths = pathForStory(baseDir, slug);
    const storyConfRaw = await loadStoryConfig(paths);
    if (!storyConfRaw) return buildMissing();
    const storyConfig = normalizeStoryConfig(storyConfRaw, serverConfig);
    const outline = await loadOutline(paths);
    const characters = storyCharacters(outline);
    const coverVersion = await getImageVersion(paths.cover);
    if (outline) {
        if (coverVersion) {
            ensureCharacterSheets(slug, paths, storyConfig, outline, characters).catch(error => {
                logError('Character sheets unavailable for story ' + slug, error);
            });
        }
        // Keep showing the title-less cover here. The library uses the
        // separately generated title card as soon as it is ready.
        backgroundGenerateVideoTitleCard(slug, paths, storyConfig, outline);
    }
    const characterPreviews = await Promise.all(characters.map(async (character, index) => {
        const number = index + 1;
        const version = await getImageVersion(path.join(paths.charactersDir, characterSheetFilename(number, character.name)));
        const portraitVersion = version ? null : await getImageVersion(paths.legacyCharacterSheet(number));
        return {...character, version, portraitVersion};
    }));
    const chapterImages = await Promise.all((outline?.chapters || []).map((_, index) => getImageVersion(paths.chapterImage(index + 1))));
    const nonce = randomBytes(18).toString('base64');
    const html = buildIndexHtml(slug, storyConfig, outline, coverVersion, characterPreviews, chapterImages,
        serverConfig.baseUrl, nonce, Boolean(serverConfig.importToken));
    return buildHtmlResponse(html, nonce);
}

async function serveChapterHtml(slug, chapterIndex, serverConfig) {
    const baseDir = serverConfig.storiesDir || STORIES_DIR;
    const paths = pathForStory(baseDir, slug);
    const storyConfRaw = await loadStoryConfig(paths);
    if (!storyConfRaw) return buildMissing();
    const outline = await loadOutline(paths);
    if (outline && (!outline.chapters || outline.chapters.length < chapterIndex)) return buildMissing();
    const imageVersion = await getImageVersion(paths.chapterImage(chapterIndex));
    const nonce = randomBytes(18).toString('base64');
    const html = buildChapterHtml(slug, chapterIndex, imageVersion, nonce);
    return buildHtmlResponse(html, nonce);
}

async function serveStoryList(serverConfig) {
    const baseDir = serverConfig.storiesDir || STORIES_DIR;
    const stories = await listStories(baseDir);
    const html = buildStoryListHtml(stories);
    return buildHtmlResponse(html);
}

function spaPreferences(settings = {}) {
    const preferences = {};
    for (const key of ['outlineModel', 'browserVoice', 'openaiTTSModel', 'openaiVoice', 'openaiInstructions']) {
        if (typeof settings[key] === 'string' || settings[key] === null) preferences[key] = settings[key];
    }
    if (typeof settings.autoplay === 'boolean') preferences.autoplay = settings.autoplay;
    return preferences;
}

async function exportStoryForSpa(slug, serverConfig) {
    const paths = pathForStory(serverConfig.storiesDir || STORIES_DIR, slug);
    const raw = await loadStoryConfig(paths);
    if (!raw) return buildMissing();
    const config = normalizeStoryConfig(raw, serverConfig);
    const outline = await loadOutline(paths);
    const chapters = [];
    for (const [index, chapter] of (outline?.chapters || []).entries()) {
        const title = chapter.chaptertitle || chapter.title || 'Chapter ' + (index + 1);
        const description = chapter.chaptershortdescription || chapter.description || '';
        const markdown = await fs.promises.readFile(paths.chapterFile(index + 1), 'utf8').catch(error => {
            if (error.code !== 'ENOENT') throw error;
            return chapter.chapterText || '';
        });
        const chapterText = normalizeChapterBody(markdown, title, description);
        chapters.push({title, description, details: chapter.chapterdetails || chapter.details || '', chapterText: chapterText || null});
    }
    const settings = {storyPrompt: config.storyIdea || outline?.storyIdea || '', ...spaPreferences(raw.spaSettings || {})};
    const language = config.language || outline?.language;
    if (language) settings.language = language;
    if (raw.outlinePrompt || outline?.outlinePrompt) settings.outlineSystemPrompt = raw.outlinePrompt || outline.outlinePrompt;
    if (raw.chapterPrompt || outline?.chapterPrompt) settings.chapterSystemPrompt = raw.chapterPrompt || outline.chapterPrompt;
    if (raw.model || raw.chatModel || outline?.model) settings.chapterModel = raw.model || raw.chatModel || outline.model;
    if (Number.isFinite(raw.temperature)) settings.temperature = raw.temperature;
    if (!Object.hasOwn(settings, 'openaiTTSModel') && raw.ttsModel) settings.openaiTTSModel = config.ttsModel;
    if (!Object.hasOwn(settings, 'openaiVoice') && raw.voice) settings.openaiVoice = config.voice;
    if (!Object.hasOwn(settings, 'openaiInstructions') && raw.ttsInstructions) settings.openaiInstructions = raw.ttsInstructions;
    const selectedIndex = raw.spaSelectedIndex;

    const response = buildOutlineResponse(JSON.stringify({
        version: 1,
        exportedAt: new Date().toISOString(),
        settings,
        storyState: {
            storyTitle: outline?.title || config.title || slug,
            storySubtitle: outline?.subtitle || raw.subtitle || null,
            storyDescription: outline?.description || raw.description || null,
            storyDetails: outline?.storyDetails || config.storyDetails || null,
            ...BookOutline.readConcept(config),
            ...BookOutline.readConcept(outline),
            storyCharacters: storyCharacters(outline || raw),
            outline: chapters,
            selectedIndex: selectedIndex === null || (Number.isInteger(selectedIndex) && selectedIndex >= 0 && selectedIndex < chapters.length)
                ? selectedIndex : (chapters.length ? 0 : null)
        },
        readingPosition: null
    }));
    response.headers['Cache-Control'] = 'no-store';
    return response;
}

async function importStoryFromExport(slug, payload, serverConfig) {
    if (!payload || typeof payload !== 'object') return {statusCode: 400, headers: {'Content-Type': 'text/plain'}, body: 'Invalid payload'};
    if (payload.version !== 1) return {statusCode: 400, headers: {'Content-Type': 'text/plain'}, body: 'Unsupported version'};
    const state = payload.storyState;
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(slug) ||
        (payload.settings != null && (typeof payload.settings !== 'object' || Array.isArray(payload.settings)))) {
        return {statusCode: 400, headers: {'Content-Type': 'text/plain'}, body: 'Invalid story ID or settings'};
    }
    const validText = value => value == null || typeof value === 'string';
    if (!state || !Array.isArray(state.outline) ||
        ![state.storyTitle, state.storySubtitle, state.storyDescription, state.storyDetails].every(validText) ||
        (state.storyCharacters != null && (!Array.isArray(state.storyCharacters) ||
            !state.storyCharacters.every(ch => ch && [ch.name, ch.description, ch.characterDetails].every(validText)))) ||
        !state.outline.every(ch => ch && typeof ch.title === 'string' && ch.title.trim() &&
            [ch.chapterText, ch.description, ch.details].every(validText))) {
        return {statusCode: 400, headers: {'Content-Type': 'text/plain'}, body: 'Invalid story or chapter data'};
    }
    const baseDir = serverConfig.storiesDir || STORIES_DIR;
    const target = pathForStory(baseDir, slug).base;
    const settings = payload.settings || {};
    const fields = ['storyTitle', 'language', 'storyPrompt', 'chapterModel', 'model', 'outlineSystemPrompt',
        'chapterSystemPrompt', 'openaiTTSModel', 'openaiVoice', 'openaiInstructions'];
    if (!fields.every(key => validText(settings[key]))) {
        return {statusCode: 400, headers: {'Content-Type': 'text/plain'}, body: 'Invalid story settings'};
    }

    const outline = {
        title: state.storyTitle || settings.storyTitle || slug,
        subtitle: state.storySubtitle || '',
        description: state.storyDescription || '',
        storyDetails: state.storyDetails || '',
        ...BookOutline.readConcept(state),
        characters: state.storyCharacters || [],
        chapters: (state.outline || []).map(function (ch, idx) {
            return {
                chaptertitle: ch.title || ('Chapter ' + (idx + 1)),
                chaptershortdescription: ch.description || '',
                chapterdetails: ch.details || '',
                chapterText: ch.chapterText ? normalizeChapterBody(ch.chapterText, ch.title, ch.description) : null
            };
        })
    };

    // Honor the SPA's speech settings (migrating retired models); browser voices cannot run on the server.
    const useServerSpeech = typeof settings.openaiTTSModel !== 'string' || !settings.openaiTTSModel || settings.openaiTTSModel === 'browser-voice';
    const config = {
        title: outline.title,
        language: settings.language || null,
        storyIdea: settings.storyPrompt || '',
        model: settings.chapterModel || settings.model || serverConfig.chatModel || DEFAULT_CHAT_MODEL,
        temperature: Number.isFinite(settings.temperature) ? settings.temperature : (serverConfig.temperature ?? DEFAULT_TEMPERATURE),
        outlinePrompt: settings.outlineSystemPrompt || serverConfig.outlinePrompt || DEFAULT_OUTLINE_PROMPT,
        chapterPrompt: settings.chapterSystemPrompt || serverConfig.chapterPrompt || DEFAULT_CHAPTER_PROMPT,
        ttsModel: normalizeSpeechModel((!useServerSpeech && settings.openaiTTSModel) || serverConfig.ttsModel || DEFAULT_TTS_MODEL),
        voice: normalizeSpeechVoice((!useServerSpeech && settings.openaiVoice) || serverConfig.voice || DEFAULT_VOICE),
        ttsInstructions: settings.openaiInstructions || '',
        spaSettings: spaPreferences(settings)
    };
    if (!outline.chapters.length) {
        config.subtitle = outline.subtitle;
        config.description = outline.description;
        config.storyDetails = outline.storyDetails;
        Object.assign(config, BookOutline.readConcept(outline));
        config.characters = outline.characters;
    }
    if (state.selectedIndex === null || (Number.isInteger(state.selectedIndex) && state.selectedIndex >= 0 && state.selectedIndex < outline.chapters.length)) {
        config.spaSelectedIndex = state.selectedIndex;
    }

    // A competing import must receive 409, never share the first caller's 201.
    const key = 'import:' + slug;
    if (jobs.has(key)) return buildConflict('Import in progress');
    return generateOnce(key, async () => {
        await ensureDir(baseDir);
        if (await fileExists(target)) return buildConflict('Story already exists');
        const temp = await fs.promises.mkdtemp(path.join(baseDir, '.import-'));
        const paths = pathForStory(baseDir, path.basename(temp));
        try {
            await ensureDir(paths.chaptersDir);
            await writeFileAtomic(paths.config, JSON.stringify(config, null, 2), 'utf8');
            if (outline.chapters.length) await writeFileAtomic(paths.outline, JSON.stringify(outline, null, 2), 'utf8');

            // write any provided chapter texts to markdown files
            for (var i = 0; i < outline.chapters.length; i++) {
                const chapterText = outline.chapters[i].chapterText;
                if (chapterText) {
                    const title = outline.chapters[i].chaptertitle || ('Chapter ' + (i + 1));
                    const md = chapterMarkdown(title, chapterText, outline.chapters[i].chaptershortdescription);
                    await writeFileAtomic(paths.chapterFile(i + 1), md, 'utf8');
                }
            }
            await fs.promises.rename(temp, target);
            logInfo('Imported story ' + slug);
            return buildCreated({status: 'created', slug});
        } catch (error) {
            await fs.promises.rm(temp, {recursive: true, force: true});
            if (['EEXIST', 'ENOTEMPTY'].includes(error.code)) return buildConflict('Story already exists');
            throw error;
        }
    });
}

module.exports = {
    logError,
    serveOutline,
    serveChapterMarkdown,
    serveChapterAudio,
    serveFeed,
    servePlaylist,
    serveZip,
    serveEpub,
    serveStoryVideo,
    serveCoverImage,
    serveListCover,
    serveCoverGeneration,
    serveCharacterSheet,
    serveCharacterSheetGeneration,
    MAX_IMAGE_CHANGES,
    serveStoryIndex,
    serveChapterHtml,
    serveChapterImage,
    serveChapterImageGeneration,
    serveStoryList,
    exportStoryForSpa,
    importStoryFromExport,
    DEFAULT_IMAGE_QUALITY,
    DEFAULT_IMAGE_SIZE,
    STORIES_DIR
};

const fs = require('fs');
const path = require('path');
const {randomBytes} = require('crypto');
const {callChatCompletions, textToSpeech, generateImage} = require('./openai');
const {playlist, audioResponse, runTool, canRenderImageCaption, publishImage, publishMp3} = require('./media');
const normalizeChapterBody = require('../docs/chapter-body');

const DEFAULT_CHAT_MODEL = 'gpt-5.1';
const DEFAULT_TEMPERATURE = 1;
const DEFAULT_TTS_MODEL = 'tts-1';
const DEFAULT_VOICE = 'alloy';
const DEFAULT_IMAGE_MODEL = 'gpt-image-2.5-flare';
const DEFAULT_IMAGE_QUALITY = 'low';
const DEFAULT_IMAGE_SIZE = '1008x672';
const MAX_IMAGE_REFERENCES = 16;
const STORIES_DIR = path.resolve(process.cwd(), 'stories');

const OUTLINE_PROMPT_FALLBACK = 'You are an assistant that creates a story outline as JSON with the following structure:\n\n- A title for the book\n- A subtitle for the book\n- A short description of the book (2-3 sentences)\n- A list of main characters with their names and one paragraph descriptions of their main traits\n- A numbered list of chapters, each with a title, short description, and a one paragraph detailed description\n\nYou will specialize in creating and narrating good night stories in the style of the users favorite authors in immersive\nnarration style. If the user doesn\'t specify an author, it should use my favorite authors Terry Pratchett, Douglas\nAdams, William Gibson, T. Kingfisher, Stanislaw Lem, Jasper Fforde.\n\nEach part of the story should be rich with detailed backstories, vivid descriptions, engaging dialogues, and detailed\ncharacter interactions. Focus on creating immersive scenes that bring the narrative to life. Dive deep into the\nthoughts, emotions, and conversations of the characters, providing a window into their experiences. Set each scene with\nprecise environmental details, making the reader feel present in the moment. The story should unfold through a series of\nwell-developed episodes, each filled with its own mini-narrative that contributes to the overall journey. Tell the plot\nstep by step as it unfolds for the main characters.';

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

function parseOutline(text) {
    try {
        const json = JSON.parse(text);
        if (json && json.chapters && Array.isArray(json.chapters)) {
            const entries = json.chapters.map(function (ch) {
                return {
                    chaptertitle: ch.chaptertitle || ch.title || 'Untitled',
                    chaptershortdescription: ch.chaptershortdescription || ch.description || '',
                    chapterdetails: ch.chapterdetails || ''
                };
            });
            return {
                title: json.title || null,
                subtitle: json.subtitle || null,
                description: json.description || null,
                characters: json.characters || null,
                chapters: entries
            };
        }
    } catch (e) {
        // ignore and fall back
    }

    const lines = (text || '').split('\n').map(function (l) { return l.trim(); }).filter(function (l) { return l; });
    const entries = [];
    for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        var match = line.match(/^\s*(\d+)\s*[.)]?\s*(.*)$/);
        var rest = match ? match[2] : line;
        var title = rest;
        var description = '';
        var sepMatch = rest.match(/^(.*?)\s*[-—:|]\s*(.*)$/);
        if (sepMatch) {
            title = sepMatch[1].trim();
            description = sepMatch[2].trim();
        }
        entries.push({chaptertitle: title, chaptershortdescription: description, chapterdetails: ''});
    }
    return {
        title: null,
        subtitle: null,
        description: null,
        characters: null,
        chapters: entries
    };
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
        zipFile: path.join(audioDir, slug + '.zip'),
        playlistFile: path.join(audioDir, slug + '.m3u'),
        epubFile: path.join(storyDir, slug + '.epub')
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
        headers: {'Content-Type': 'text/markdown'},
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
        author: config.author || config.creator || null,
        language: config.language || config.lang || null,
        storyIdea: config.storyIdea || config.storyPrompt || config.prompt || '',
        model: config.model || config.chatModel || serverConfig.chatModel || DEFAULT_CHAT_MODEL,
        temperature: config.temperature !== undefined ? config.temperature : (serverConfig.temperature !== undefined ? serverConfig.temperature : DEFAULT_TEMPERATURE),
        outlinePrompt: config.outlinePrompt || serverConfig.outlinePrompt || DEFAULT_OUTLINE_PROMPT,
        chapterPrompt: config.chapterPrompt || serverConfig.chapterPrompt || DEFAULT_CHAPTER_PROMPT,
        ttsModel: config.ttsModel || serverConfig.ttsModel || DEFAULT_TTS_MODEL,
        voice: config.voice || serverConfig.voice || DEFAULT_VOICE,
        imageModel: config.imageModel || serverConfig.imageModel || DEFAULT_IMAGE_MODEL,
        imageQuality: config.imageQuality || serverConfig.imageQuality || DEFAULT_IMAGE_QUALITY,
        imageSize: config.imageSize || serverConfig.imageSize || DEFAULT_IMAGE_SIZE,
        ttsInstructions: config.ttsInstructions || '',
        serviceTier: config.serviceTier || config.service_tier || serverConfig.serviceTier || null,
        maxTokens: config.maxTokens || config.max_completion_tokens || null
    };
}

async function generateOutline(storyConfig) {
    const messages = [];
    const langInstr = getLanguageInstruction(storyConfig.language);

    messages.push({role: 'system', content: storyConfig.outlinePrompt + '\n\n' + langInstr});
    messages.push({role: 'user', content: storyConfig.storyIdea});

    const responseFormat = {
        type: 'json_schema',
        json_schema: {
            name: 'story_outline',
            strict: true,
            schema: {
                type: 'object',
                properties: {
                    title: {type: 'string'},
                    subtitle: {type: 'string'},
                    description: {type: 'string'},
                    characters: {
                        type: 'array',
                        minItems: 1,
                        items: {
                            type: 'object',
                            properties: {
                                name: {type: 'string'},
                                description: {type: 'string'}
                            },
                            required: ['name', 'description'],
                            additionalProperties: false
                        }
                    },
                    chapters: {
                        type: 'array',
                        minItems: 1,
                        items: {
                            type: 'object',
                            properties: {
                                chaptertitle: {type: 'string'},
                                chaptershortdescription: {type: 'string'},
                                chapterdetails: {type: 'string'}
                            },
                            required: ['chaptertitle', 'chaptershortdescription', 'chapterdetails'],
                            additionalProperties: false
                        }
                    }
                },
                required: ['title', 'subtitle', 'description', 'characters', 'chapters'],
                additionalProperties: false
            }
        }
    };

    const text = await callChatCompletions(messages, {
        response_format: responseFormat,
        model: storyConfig.model,
        temperature: storyConfig.temperature,
        maxTokens: storyConfig.maxTokens,
        service_tier: storyConfig.serviceTier
    }).catch(async function (err) {
        // fallback without response_format if API rejects it
        logError('Outline generation failed with response_format, retrying without it', err);
        return callChatCompletions(messages, {
            model: storyConfig.model,
            temperature: storyConfig.temperature,
            maxTokens: storyConfig.maxTokens,
            service_tier: storyConfig.serviceTier
        });
    });
    const parsed = parseOutline(text);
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

    var contextInfo = '';
    if (outline.title || outline.subtitle || outline.description || outline.characters) {
        const meta = {
            title: outline.title,
            subtitle: outline.subtitle,
            description: outline.description,
            characters: outline.characters
        };
        contextInfo += '\n\nBook context:\n```json\n' + JSON.stringify(meta, null, 2) + '\n```';
    }
    contextInfo += '\n\nThe story prompt is: ' + storyConfig.storyIdea;

    messages.push({
        role: 'system',
        content: storyConfig.chapterPrompt + '\n\n' + langInstr + contextInfo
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
    const items = outline.chapters.map(function (chapter, i) {
        const idx = i + 1;
        const padded = String(idx).padStart(3, '0');
        const chTitle = chapter.chaptertitle || chapter.title || ('Chapter ' + idx);
        const desc = chapter.chaptershortdescription || chapter.chapterdetails || '';
        const mdLink = base + '/stories/' + slug + '/chapters/' + idx + '.md';
        const audioLink = base + '/stories/' + slug + '/audio/' + padded + '.mp3';
        const length = enclosureLengths && enclosureLengths[i] ? enclosureLengths[i] : 0;
        return [
            '  <item>',
            '    <title>' + xmlEscape(chTitle) + '</title>',
            '    <description>' + xmlEscape(desc) + '</description>',
            '    <link>' + xmlEscape(audioLink) + '</link>',
            '    <guid isPermaLink="false">' + xmlEscape(slug + '-chapter-' + idx) + '</guid>',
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
    for (var i = 0; i < outline.chapters.length; i++) {
        const audioPath = paths.audioFile(i + 1);
        try {
            const stat = await fs.promises.stat(audioPath);
            lengths.push(stat.size);
        } catch (e) {
            lengths.push(0);
        }
    }
    return lengths;
}

function chunkTextForTts(text, limit) {
    const maxLen = limit || 4000;
    const paragraphs = text.split(/\n\s*\n/);
    const chunks = [];
    let current = '';
    function pushCurrent() {
        if (current.trim()) chunks.push(current.trim());
        current = '';
    }
    for (var i = 0; i < paragraphs.length; i++) {
        var p = paragraphs[i].trim();
        if (!p) continue;
        if (p.length > maxLen) {
            // split large paragraph by sentences
            var sentences = p.split(/(?<=[.!?])\s+/);
            for (var s = 0; s < sentences.length; s++) {
                var sentence = sentences[s];
                if (sentence.length > maxLen) {
                    pushCurrent();
                    for (const char of sentence) {
                        if (current.length + char.length > maxLen) pushCurrent();
                        current += char;
                    }
                    continue;
                }
                if ((current + ' ' + sentence).trim().length > maxLen) {
                    pushCurrent();
                    current = sentence;
                } else {
                    current = (current ? current + ' ' : '') + sentence;
                }
            }
            continue;
        }
        if ((current + '\n\n' + p).trim().length > maxLen) {
            pushCurrent();
        }
        current = current ? current + '\n\n' + p : p;
    }
    pushCurrent();
    return chunks;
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

async function ensureAudio(index, slug, paths, outline, config) {
    const file = paths.audioFile(index);
    return generateOnce('audio:' + slug + ':' + index, async () => {
        if (await fileExists(file)) return;
        await ensureDir(paths.audioDir);
        // Detect missing tooling before incurring generation charges.
        await runTool('ffmpeg', ['-version'], paths.audioDir);
        if (!await fileExists(paths.cover)) backgroundGenerateCover(slug, paths, config, outline);
        if (!await fileExists(paths.chapterFile(index))) await ensureChaptersThrough(index, slug, paths, outline, config);
        const chapter = (await readChapter(paths, index, outline)).replace(/^# /, '');
        const buffers = [];
        logInfo('Generating audio for chapter ' + index + ' of story ' + slug);
        for (const part of chunkTextForTts(chapter, 4000)) {
            buffers.push(await textToSpeech(part, {model: config.ttsModel, voice: config.voice, instructions: config.ttsInstructions}));
        }
        const cover = await fileExists(paths.cover) ? paths.cover : null;
        await publishMp3(file, buffers, index, config, cover);
        logInfo('Finished audio for chapter ' + index + ' of story ' + slug);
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
    if (!outline.chapters || outline.chapters.length < chapterIndex) return buildMissing();

    // Media probes should not synthesize a chapter just to learn its length.
    if (method === 'HEAD' && !await fileExists(paths.audioFile(chapterIndex))) {
        return {statusCode: 200, headers: {'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes'}};
    }
    await ensureAudio(chapterIndex, slug, paths, outline, storyConfig);
    if (response && (response.destroyed || response.writableEnded)) return;
    if (method === 'GET' && !range && chapterIndex < outline.chapters.length) {
        backgroundGenerateAudio(chapterIndex + 1, slug, paths, outline, storyConfig);
    }
    return audioResponse(paths.audioFile(chapterIndex), method, range);
}

async function ensureZip(slug, paths, outline, storyConfig) {
    return generateOnce('zip:' + slug, async () => {
        if (await fileExists(paths.zipFile)) return paths.zipFile;
        await ensureDir(paths.audioDir);
        await runTool('zip', ['-v'], paths.audioDir);
        const names = [];
        for (let i = 1; i <= outline.chapters.length; i++) {
            await ensureAudio(i, slug, paths, outline, storyConfig);
            names.push(path.basename(paths.audioFile(i)));
        }
        await writeFileAtomic(paths.playlistFile, playlist(outline), 'utf8');
        names.push(path.basename(paths.playlistFile));
        const tmp = paths.zipFile + '.tmp.zip';
        try {
            await fs.promises.rm(tmp, {force: true});
            await runTool('zip', ['-q', '-0', tmp, ...names], paths.audioDir);
            await fs.promises.rename(tmp, paths.zipFile);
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

function buildEpubNav(outline) {
    const safeTitle = xmlEscape(outline.title || 'Story');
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
        '    </ol>',
        '  </nav>',
        '</body>',
        '</html>',
        ''
    ].join('\n');
}

function buildEpubNcx(identifier, outline) {
    const safeTitle = xmlEscape(outline.title || 'Story');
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
    }).join('\n');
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
        navPoints,
        '</navMap>',
        '</ncx>',
        ''
    ].join('\n');
}

function buildEpubOpf(identifier, outline, storyConfig, coverFormat) {
    const title = outline.title || storyConfig.title || 'Story';
    const author = storyConfig.author || '';
    const lang = (storyConfig.language || 'en').split(/[_-]/)[0] || 'en';
    const description = outline.description || outline.subtitle || '';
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
    const coverItem = coverFormat ? '    <item id="cover-image" href="images/' + coverFormat.name +
        '" media-type="' + coverFormat.mime + '" properties="cover-image" />' : '';
    return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="bookid" version="3.0" xml:lang="' + xmlEscape(lang) + '">',
        '  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">',
        '    <dc:identifier id="bookid">' + xmlEscape(identifier) + '</dc:identifier>',
        '    <dc:title>' + xmlEscape(title) + '</dc:title>',
        '    <dc:language>' + xmlEscape(lang) + '</dc:language>',
        (author ? '    <dc:creator>' + xmlEscape(author) + '</dc:creator>' : ''),
        (description ? '    <dc:description>' + xmlEscape(description) + '</dc:description>' : ''),
        '    <meta property="dcterms:modified">' + xmlEscape(modified) + '</meta>',
        '  </metadata>',
        '  <manifest>',
        '    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />',
        '    <item id="toc" href="toc.ncx" media-type="application/x-dtbncx+xml" />',
        '    <item id="css" href="styles.css" media-type="text/css" />',
        coverItem,
        chapterItems,
        '  </manifest>',
        '  <spine toc="toc">',
        spineItems,
        '  </spine>',
        '</package>',
        ''
    ].filter(function (line) { return line !== ''; }).join('\n');
}

async function ensureEpub(slug, paths, outline, storyConfig) {
    return generateOnce('epub:' + slug, async () => {
        if (await fileExists(paths.epubFile)) return paths.epubFile;
        try {
            await buildEpub(slug, paths, outline, storyConfig);
            return paths.epubFile;
        } finally {
            await fs.promises.rm(paths.epubDir, {recursive: true, force: true});
        }
    });
}

async function buildEpub(slug, paths, outline, storyConfig) {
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
    if (!await fileExists(paths.cover)) await ensureCover(slug, paths, storyConfig, outline);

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
        'p { margin: 0 0 1em 0; }'
    ].join('\n');
    await fs.promises.writeFile(path.join(oebpsDir, 'styles.css'), css);

    const identifier = 'story:' + slug;
    for (var j = 0; j < total; j++) {
        const idx = j + 1;
        const padded = String(idx).padStart(3, '0');
        const chapterInfo = outline.chapters[j] || {};
        const chapterTitle = chapterInfo.chaptertitle || chapterInfo.title || ('Chapter ' + idx);
    const cleaned = await readChapter(paths, idx, outline, false);
        const body = [
            '<h1>' + xmlEscape('Chapter ' + idx + ': ' + chapterTitle) + '</h1>',
            markdownToXhtmlBody(cleaned)
        ].join('\n');
        const xhtml = buildEpubXhtml(chapterTitle, storyConfig.language, body);
        await fs.promises.writeFile(path.join(chaptersDir, 'chapter-' + padded + '.xhtml'), xhtml);
    }

    const navXhtml = buildEpubNav(outline);
    await fs.promises.writeFile(path.join(oebpsDir, 'nav.xhtml'), navXhtml);
    const tocNcx = buildEpubNcx(identifier, outline);
    await fs.promises.writeFile(path.join(oebpsDir, 'toc.ncx'), tocNcx);
    const coverData = await fs.promises.readFile(paths.cover);
    const coverFormat = isPng(coverData)
        ? {name: 'cover.png', mime: 'image/png'}
        : {name: 'cover.jpg', mime: 'image/jpeg'};
    const opf = buildEpubOpf(identifier, outline, storyConfig, coverFormat);
    await fs.promises.writeFile(path.join(oebpsDir, 'content.opf'), opf);

    await fs.promises.writeFile(path.join(imagesDir, coverFormat.name), coverData);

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
        description: typeof character?.description === 'string' ? character.description.trim() : ''
    })).filter(character => character.name || character.description);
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
            const width = Math.max(6, Math.floor(Math.min(384, 1536 / Math.max(columns, rows)) / 6) * 6);
            const height = width * 2 / 3;
            const grid = path.join(dir, grids.length + '.jpg');
            await runTool('ffmpeg', [
                '-nostdin', '-loglevel', 'error', '-reinit_filter', '0', '-start_number', String(offset + 1), '-i', 'sheet-%d.jpg',
                '-vf', `scale=${width}:${height},tile=${columns}x${rows}:nb_frames=${frames}:padding=4:color=white`,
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
                'Compose a single cover scene. Show only the characters that suit the scene.');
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

function backgroundGenerateChapterImages(slug, paths, storyConfig, outline, characters) {
    if (chapterImageQueues.has(slug)) return;
    const pending = new Set(outline.chapters.map((_, index) => index + 1));
    chapterImageQueues.set(slug, pending);
    generateChapterImages(slug, paths, storyConfig, outline, characters, pending)
        .catch(error => logError('Chapter images unavailable for story ' + slug, error))
        .finally(() => chapterImageQueues.delete(slug));
}

async function generateChapterImages(slug, paths, storyConfig, outline, characters, pending) {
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
                ] : [])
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
    const pending = chapterImageQueues.get(slug)?.has(index);
    const file = paths.chapterImage(index);
    if (await fileExists(file)) {
        if (method === 'HEAD') return {statusCode: 200, headers: {'Content-Type': 'image/jpeg'}};
        const response = buildImageResponse(await fs.promises.readFile(file));
        response.headers['Cache-Control'] = 'no-cache';
        return response;
    }
    return pending ? buildPendingImage() : buildMissing();
}

async function serveChapterImageGeneration(slug, serverConfig, method) {
    const paths = pathForStory(serverConfig.storiesDir || STORIES_DIR, slug);
    if (!await fileExists(paths.config)) return buildMissing();
    if (method === 'GET') {
        const pending = [...(chapterImageQueues.get(slug) || [])];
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
    if (chapterImageQueues.has(slug)) return buildPendingImage();
    const outline = await loadOutline(paths);
    const storyConfRaw = await loadStoryConfig(paths);
    if (!storyConfRaw || !outline?.chapters?.length) return buildMissing();
    const characters = storyCharacters(outline);
    const sheets = characters.map((character, i) => characterSheetFilename(i + 1, character.name));
    const ready = await Promise.all(sheets.map(file => fileExists(path.join(paths.charactersDir, file))));
    if (chapterImageQueues.has(slug)) return buildPendingImage();
    if (ready.includes(false) || sheets.some(file => jobs.has(characterSheetJobKey(slug, file)))) {
        return buildConflict('Wait for the character sheets to finish before generating chapter images.');
    }
    backgroundGenerateChapterImages(slug, paths, normalizeStoryConfig(storyConfRaw, serverConfig), outline, characters);
    return buildPendingImage();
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
    const prefix = serverConfig.baseUrl.replace(/\/+$/, '') + '/stories/' + slug + '/audio/';
    return buildPlaylistResponse(playlist(outline, prefix));
}

function renderChapterImage(slug, index, version, thumbnail = false) {
    const url = '/stories/' + slug + '/chapters/' + index + '.jpg';
    const source = version ? 'src="' + url + '?v=' + version + '"' : 'hidden';
    const layout = thumbnail ? 'chapter-image-thumbnail float-lg-start me-lg-3 mb-2' : 'w-100 mb-3';
    return '<img ' + source + ' data-chapter-image="' + url + '" data-chapter-index="' + index + '" data-version="' +
        (version || '') + '" class="img-fluid rounded ' + layout + '" alt="Illustration for chapter ' + index + '">';
}

const CHAPTER_IMAGE_SCRIPT = `
    function loadChapterImages() {
        const images = [...document.querySelectorAll('img[data-chapter-image]')];
        if (!images.length) return;
        const button = document.getElementById('generate-chapter-images');
        const status = document.getElementById('chapter-image-status');
        const endpoint = '/stories/' + slug + '/chapter-image-generation';
        const progress = button ? 'Generating chapter images…' : 'Generating chapter image…';

        async function poll(previousVersions) {
            try {
                const response = await fetch(endpoint, {cache: 'no-store'});
                if (!response.ok) throw new Error('Chapter image status unavailable');
                const {pending, versions} = await response.json();
                const pendingChapters = new Set(pending);
                const active = images.some(image => pendingChapters.has(Number(image.dataset.chapterIndex)));
                const results = await Promise.allSettled(images.map(async image => {
                    const version = versions[image.dataset.chapterIndex];
                    if (!version || version === image.dataset.version) return;
                    const replacement = new Image();
                    replacement.src = image.dataset.chapterImage + '?v=' + encodeURIComponent(version);
                    await replacement.decode();
                    image.src = replacement.src;
                    image.dataset.version = version;
                    image.hidden = false;
                }));
                if (active) {
                    status.textContent = progress;
                    setTimeout(() => poll(previousVersions), 4000);
                    return;
                }
                const unchanged = previousVersions && images.some((image, index) => image.dataset.version === previousVersions[index]);
                const failedToLoad = results.some(result => result.status === 'rejected');
                status.textContent = unchanged || failedToLoad ? 'Some chapter images could not be updated.' : '';
                if (button && images.every(image => image.dataset.version)) button.textContent = 'Regenerate chapter images';
            } catch (error) {
                status.textContent = 'Could not load chapter image status.';
            }
            if (button) button.disabled = false;
        }

        if (button) button.addEventListener('click', async () => {
            button.disabled = true;
            status.textContent = progress;
            const previousVersions = images.map(image => image.dataset.version);
            try {
                const response = await fetch(endpoint, {method: 'POST', headers: {'X-Story-Action': 'generate-chapter-images'}});
                if (response.status === 409) {
                    status.textContent = await response.text();
                    button.disabled = false;
                    return;
                }
                if (response.status !== 202) throw new Error('Chapter image generation was not accepted');
                await poll(previousVersions);
            } catch (error) {
                status.textContent = 'Could not start chapter image generation.';
                button.disabled = false;
            }
        });
        poll();
    }
`;

function buildIndexHtml(slug, config, outline, coverVersion, characters, chapterImages, baseUrl, nonce) {
    var safeSlug = xmlEscape(slug);
    var base = (baseUrl || '').replace(/\/+$/, '');
    var coverPath = '/stories/' + safeSlug + '/cover.jpg';
    var coverUrl = base ? (base + coverPath) : coverPath;
    const hasCover = Boolean(coverVersion);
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
            items += '<div class="p-3 mb-3 rounded shadow-sm clearfix" style="background-color:#f5f7fb;">' +
                renderChapterImage(safeSlug, idx, chapterImages[i], true) +
                '<div class="d-flex justify-content-between align-items-center mb-2">' +
                '<div><span class="badge bg-info text-dark me-2">Chapter ' + idx + '</span><strong>' + xmlEscape(title) + '</strong></div>' +
                '<div class="small text-muted">' + xmlEscape(desc) + '</div>' +
                '</div>' +
                '<div class="d-flex gap-2 flex-wrap">' +
                '<a class="btn btn-sm btn-outline-primary" href="' + xmlEscape(mdLink) + '">Markdown</a>' +
                '<a class="btn btn-sm btn-outline-success" href="' + xmlEscape(htmlLink) + '">Read as HTML</a>' +
                '<a class="btn btn-sm btn-outline-secondary" href="' + xmlEscape(audioLink) + '">Audio (mp3)</a>' +
                '</div>' +
                '</div>';
        }
        chapterSection = '<h3 class="mb-3">Chapters</h3>' + items;
    } else {
        chapterSection = '<div class="alert alert-warning">Outline not generated yet. Use the button below to start.</div>';
    }

    var outlineMeta = '';
    if (outline) {
        outlineMeta =
            '<div class="mb-3"><strong>Title:</strong> ' + xmlEscape(outline.title || config.title || '') + '</div>' +
            '<div class="mb-3"><strong>Subtitle:</strong> ' + xmlEscape(outline.subtitle || '') + '</div>' +
            '<div class="mb-3"><strong>Description:</strong><br>' + xmlEscape(outline.description || '') + '</div>';
    }

    const charactersHtml = characters.length ? '<h4>Characters</h4>' + characters.map((character, index) => {
        const name = xmlEscape(character.name || 'Character ' + (index + 1));
        const sheetUrl = '/stories/' + safeSlug + '/characters/' + characterSheetFilename(index + 1, character.name);
        const previewVersion = character.version || character.portraitVersion;
        const previewUrl = character.version ? sheetUrl : '/stories/' + safeSlug + '/characters/' + (index + 1) + '.jpg';
        const source = previewVersion ? ' src="' + previewUrl + '?v=' + previewVersion + '"' : '';
        return '<div class="character-card p-3 mb-2 rounded" data-image-generation="' + sheetUrl + '/generation"' +
            ' data-image-path="' + sheetUrl + '" data-image-kind="character sheet" data-action="regenerate-character-sheet">' +
            '<div><button class="artwork-zoom character-sheet rounded" type="button" aria-label="Enlarge character sheet for ' + name + '"' +
            (previewVersion ? '' : ' hidden') + '><img' + source + ' alt="Character sheet for ' + name + '"></button></div>' +
            '<div><strong>' + name + '</strong> ' + xmlEscape(character.description) +
            '<div class="mt-2"><button class="btn btn-pastel btn-sm" type="button" disabled data-regenerate-image data-version="' +
            (character.version || '') + '" aria-label="Regenerate character sheet for ' + name + '">Regenerate character sheet</button>' +
            '<p class="text-muted small mb-0" role="status" data-image-status>' + (character.version ? '' : 'Generating character sheet…') + '</p></div></div></div>';
    }).join('') : '';

    var storyIdea = xmlEscape(config.storyIdea || '');
    var language = xmlEscape(config.language || '');
    var hasOutline = !!outline;
    var outlineBtn = '';
    if (!hasOutline) {
        outlineBtn = '<button id="generate-btn" class="btn btn-primary btn-sm">Generate outline</button>';
    }

    var coverHtml = '';
    if (hasCover || hasOutline) {
        const imageSource = hasCover ? 'src="' + coverPath + '?v=' + coverVersion + '"' : '';
        coverHtml = '<div><button class="artwork-zoom story-cover rounded shadow-sm float-md-end ms-md-3 mb-3" type="button" aria-label="Enlarge book cover"' +
            (hasCover ? '' : ' hidden') + '><img ' + imageSource + ' alt="Book cover"></button>';
        coverHtml += '</div>';
    }
    const coverControls = hasOutline ?
        '<button class="btn btn-pastel" type="button" data-regenerate-image data-version="' + (coverVersion || '') + '" disabled>' +
        (hasCover ? 'Regenerate cover' : 'Generate cover') + '</button>' : '';
    const coverStatus = hasOutline ? '<p class="text-muted small mb-0" role="status" data-image-status>' +
        (hasCover ? '' : 'Generating cover…') + '</p>' : '';
    const coverGeneration = hasOutline ? ' data-image-generation="/stories/' + safeSlug + '/cover-generation"' +
        ' data-image-path="' + coverPath + '" data-image-kind="cover" data-action="regenerate-cover"' : '';
    const artworkDialog = coverHtml ? '<dialog id="artwork-dialog" aria-label="Enlarged image">' +
        '<button type="button" aria-label="Close enlarged image"><img alt=""></button></dialog>' : '';
    const chapterControls = chapterImages.length ? '<button id="generate-chapter-images" class="btn btn-pastel" type="button" disabled>' +
        (chapterImages.every(Boolean) ? 'Regenerate chapter images' : 'Generate chapter images') + '</button>' : '';
    const promptDialog = hasOutline ? '<dialog id="image-prompt-dialog" class="rounded shadow p-3" aria-labelledby="image-prompt-title">' +
        '<h2 id="image-prompt-title" class="h5"></h2>' +
        '<label for="image-prompt" class="form-label">Additional prompt (optional)</label>' +
        '<textarea id="image-prompt" class="form-control" rows="3" maxlength="' + MAX_IMAGE_CHANGES + '" autofocus></textarea>' +
        '<div class="d-flex justify-content-end gap-2 mt-3"><button class="btn btn-outline-secondary" type="button" data-cancel>Cancel</button>' +
        '<button class="btn btn-primary" type="button" data-confirm>Generate</button></div></dialog>' : '';

    var socialMeta = '';
    if (hasCover) {
        var metaTitle = xmlEscape(config.title || slug);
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
        '<title>Story: ' + xmlEscape(config.title || slug) + '</title>' +
        socialMeta +
        '<link rel="alternate" type="application/rss+xml" title="RSS feed for ' + xmlEscape(config.title || slug) + '" href="/stories/' + safeSlug + '/feed.rss">' +
        '<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.2/dist/css/bootstrap.min.css">' +
        '<style>body{background:linear-gradient(135deg,#fdfbfb 0%,#ebedee 100%);} .card-soft{border:0;border-radius:16px;box-shadow:0 10px 30px rgba(0,0,0,0.08);} .btn-pastel{background-color:#dbeafe;color:#1e3a8a;border:0;} .btn-pastel:hover{background-color:#bfdbfe;color:#1e3a8a;}' +
        '.character-card{display:grid;grid-template-columns:min(8rem,30%) minmax(0,1fr);align-items:start;gap:.75rem;background:#f1f8ff;overflow-wrap:anywhere;}' +
        '.artwork-zoom{border:0;padding:0;overflow:hidden;cursor:zoom-in;} .artwork-zoom img{display:block;width:100%;height:auto;}' +
        '.character-sheet{width:100%;} .story-cover{width:min(320px,100%);}' +
        '.chapter-image-thumbnail{width:min(24rem,100%);}' +
        '#image-prompt-dialog{width:min(28rem,calc(100% - 2rem));border:0;} #image-prompt-dialog::backdrop{background:rgba(0,0,0,.4);}' +
        '#artwork-dialog{border:0;padding:0;max-width:100vw;max-height:100dvh;background:transparent;overflow:hidden;} #artwork-dialog::backdrop{background:rgba(0,0,0,.85);}' +
        '#artwork-dialog button{display:block;border:0;padding:0;background:transparent;cursor:zoom-out;} #artwork-dialog img{display:block;width:100vw;height:100dvh;object-fit:contain;}</style>' +
        '</head><body>' +
        '<div class="container py-4">' +
        '<div class="card card-soft p-4 mb-4" style="background-color:#fffaf5;">' +
        '<div' + coverGeneration + '>' +
        coverHtml +
        '<h1 class="h3 mb-3">' + xmlEscape(config.title || 'Story') + '</h1>' +
        '<p class="text-muted mb-1"><strong>Language:</strong> ' + language + '</p>' +
        '<p class="text-muted"><strong>Story idea:</strong> ' + storyIdea + '</p>' +
        '<div class="d-flex gap-2 flex-wrap mt-2">' +
        '<a class="btn btn-pastel" target="_blank" href="/stories/' + safeSlug + '/outline.json">Outline JSON</a>' +
        '<a class="btn btn-pastel" target="_blank" href="/stories/' + safeSlug + '/feed.rss">Feed</a>' +
        '<a class="btn btn-pastel" target="_blank" href="/stories/' + safeSlug + '/' + safeSlug + '.epub">Download (epub)</a>' +
        '<a class="btn btn-pastel" target="_blank" href="/stories/' + safeSlug + '/audio/' + safeSlug + '.m3u">Playlist (m3u)</a>' +
        '<a class="btn btn-pastel" target="_blank" href="/stories/' + safeSlug + '/audio/' + safeSlug + '.zip">Download all audio (zip)</a>' +
        coverControls +
        chapterControls +
        '</div>' +
        coverStatus +
        (chapterControls ? '<p id="chapter-image-status" class="text-muted small mb-0" role="status"></p>' : '') +
        '<div class="clearfix"></div>' +
        '</div>' +
        '</div>' +
        '<div class="card card-soft p-4 mb-4" style="background-color:#f6ffed;">' +
        '<div class="d-flex justify-content-between align-items-center mb-3"><h3 class="h5 mb-0">Outline</h3>' +
        outlineBtn +
        '</div>' +
        '<div id="status" class="text-muted small mb-3"></div>' +
        outlineMeta +
        charactersHtml +
        '</div>' +
        '<div class="card card-soft p-4" style="background-color:#fff;">' +
        chapterSection +
        '</div>' +
        '</div>' +
        artworkDialog +
        promptDialog +
        '<script nonce="' + nonce + '">' +
        '(function(){' +
        'var slug="' + safeSlug + '";' +
        'var btn=document.getElementById("generate-btn");' +
        'var statusEl=document.getElementById("status");' +
        'function setStatus(msg,cls){statusEl.textContent=msg;statusEl.className="mb-3 "+(cls||"text-muted small");}' +
        'function poll(){setStatus("Generating outline...","text-info");fetch("/stories/"+slug+"/outline.json").then(function(r){if(r.status===200){r.json().then(function(){location.reload();});return;}if(r.status===202){setTimeout(poll,1500);return;}setStatus("Failed: "+r.status+" "+r.statusText,"text-danger");}).catch(function(e){setStatus("Error: "+e.message,"text-danger");});}' +
        'if(btn){btn.addEventListener("click",function(){poll();});}' +
        `const promptDialog = document.getElementById('image-prompt-dialog');
        const promptInput = promptDialog?.querySelector('textarea');
        let confirmPrompt;
        if (promptDialog) {
            promptDialog.querySelector('[data-cancel]').addEventListener('click', () => promptDialog.close());
            promptDialog.querySelector('[data-confirm]').addEventListener('click', () => {
                const changes = promptInput.value;
                promptDialog.close();
                confirmPrompt(changes);
            });
        }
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

            async function requestImage(changes) {
                draft = changes;
                regenerate.disabled = true;
                status.textContent = 'Generating ' + imageKind + '…';
                try {
                    const options = {
                        method: 'POST',
                        headers: {'X-Story-Action': action}
                    };
                    if (changes.trim()) {
                        options.headers['Content-Type'] = 'application/json';
                        options.body = JSON.stringify({changes: changes.trim()});
                    }
                    const response = await fetch(imageGeneration, options);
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
                promptDialog.querySelector('h2').textContent = regenerate.getAttribute('aria-label') || regenerate.textContent;
                promptInput.value = draft;
                confirmPrompt = requestImage;
                promptDialog.showModal();
            });
            pollImage(displayedVersion);
        });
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
        }` + CHAPTER_IMAGE_SCRIPT +
        'loadChapterImages();' +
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
        '<style>body{background:#f8fafc;} .card-soft{border:0;border-radius:16px;box-shadow:0 10px 30px rgba(0,0,0,0.08);} .chapter-body h1{font-size:1.6rem;margin-bottom:1rem;} .chapter-body p{line-height:1.7;}</style>' +
        '</head><body>' +
        '<div class="container py-4">' +
        '<div class="mb-3"><a class="btn btn-outline-secondary btn-sm" href="/stories/' + safeSlug + '/index.html">&larr; Back to story</a></div>' +
        '<div class="card card-soft p-4" style="background-color:#fffaf5;">' +
        '<div class="d-flex justify-content-between flex-wrap align-items-center mb-3">' +
        '<div><div class="text-muted small">Story: ' + safeSlug + '</div><h1 class="h4 mb-0" id="chapter-title">Chapter ' + idx + '</h1></div>' +
        '<div class="d-flex align-items-center">' + prev + next + '</div>' +
        '</div>' +
        '<div id="status" class="text-muted mb-2 small">Loading chapter...</div>' +
        '<div>' + renderChapterImage(safeSlug, idx, imageVersion) +
        '<p id="chapter-image-status" class="text-muted small mb-0" role="status"></p></div>' +
        '<div id="chapter-content" class="chapter-body"></div>' +
        '</div>' +
        '</div>' +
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
        CHAPTER_IMAGE_SCRIPT +
        'loadOutline().then(function(out){updateNav(out);loadChapterImages();}).catch(function(e){setStatus(e.message,"text-danger");});' +
        'loadMarkdown().then(function(md){setStatus("","text-muted");contentEl.innerHTML=marked.parse(md);}).catch(function(e){setStatus(e.message,"text-danger");});' +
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
        const outlineReady = await fileExists(p.outline);
        stories.push({
            slug: slug,
            title: conf.title || slug,
            language: conf.language || '',
            idea: conf.storyIdea || conf.storyPrompt || '',
            coverReady: await fileExists(p.cover),
            outlineReady: outlineReady
        });
    }
    return stories;
}

function buildStoryListHtml(stories) {
    var cards = '';
    if (!stories || stories.length === 0) {
        cards = '<div class="alert alert-info">No stories found yet. Add a folder under stories/&lt;slug&gt;/ with a config.json to begin.</div>';
    } else {
        for (var i = 0; i < stories.length; i++) {
            var s = stories[i];
            // Only request existing artwork. A missing cover would start billable generation.
            const thumbnail = s.coverReady
                ? '<img loading="lazy" width="112" height="112" class="float-end rounded ms-3 mb-2" alt="" src="/stories/' +
                    xmlEscape(s.slug) + '/cover.jpg">'
                : '';
            cards += '<div class="card card-soft mb-3" style="background-color:#fffaf5;">' +
                '<div class="card-body">' + thumbnail +
                '<div class="d-flex justify-content-between flex-wrap align-items-start mb-2">' +
                '<div><h2 class="h5 mb-1">' + xmlEscape(s.title) + '</h2>' +
                '<div class="text-muted small">Slug: ' + xmlEscape(s.slug) + ' • Language: ' + xmlEscape(s.language) + '</div></div>' +
                '<span class="badge ' + (s.outlineReady ? 'bg-success' : 'bg-warning text-dark') + '">' + (s.outlineReady ? 'Outline ready' : 'Outline pending') + '</span>' +
                '</div>' +
                '<p class="mb-3">' + xmlEscape(s.idea) + '</p>' +
                '<a class="btn btn-primary btn-sm" href="/stories/' + xmlEscape(s.slug) + '/index.html">Open story</a>' +
                '</div></div>';
        }
    }

    return '<!doctype html><html lang="en"><head>' +
        '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<title>Story Index</title>' +
        '<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.2/dist/css/bootstrap.min.css">' +
        '<style>body{background:linear-gradient(135deg,#fdfbfb 0%,#ebedee 100%);} .card-soft{border:0;border-radius:16px;box-shadow:0 10px 30px rgba(0,0,0,0.08);} </style>' +
        '</head><body>' +
        '<div class="container py-4">' +
        '<div class="mb-4"><h1 class="h3">Stories</h1><p class="text-muted">Available story configurations detected under stories/.</p><a class="btn btn-primary" href="/weaver/">Open Dreamweaver</a></div>' +
        cards +
        '</div>' +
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
        } else {
            backgroundGenerateCover(slug, paths, storyConfig, outline);
        }
    }
    const characterPreviews = await Promise.all(characters.map(async (character, index) => {
        const number = index + 1;
        const version = await getImageVersion(path.join(paths.charactersDir, characterSheetFilename(number, character.name)));
        const portraitVersion = version ? null : await getImageVersion(paths.legacyCharacterSheet(number));
        return {...character, version, portraitVersion};
    }));
    const chapterImages = await Promise.all((outline?.chapters || []).map((_, index) => getImageVersion(paths.chapterImage(index + 1))));
    const nonce = randomBytes(18).toString('base64');
    const html = buildIndexHtml(slug, storyConfig, outline, coverVersion, characterPreviews, chapterImages, serverConfig.baseUrl, nonce);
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
    const settings = {storyPrompt: config.storyIdea || outline?.storyIdea || ''};
    const language = config.language || outline?.language;
    if (language) settings.language = language;
    if (raw.outlinePrompt) settings.outlineSystemPrompt = raw.outlinePrompt;
    if (raw.chapterPrompt) settings.chapterSystemPrompt = raw.chapterPrompt;
    if (raw.model || raw.chatModel) settings.chapterModel = config.model;

    const response = buildOutlineResponse(JSON.stringify({
        version: 1,
        settings,
        storyState: {
            storyTitle: outline?.title || config.title || slug,
            storySubtitle: outline?.subtitle || null,
            storyDescription: outline?.description || null,
            storyCharacters: storyCharacters(outline),
            outline: chapters,
            selectedIndex: chapters.length ? 0 : null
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
    if (!state || !Array.isArray(state.outline) || !state.outline.length ||
        ![state.storyTitle, state.storySubtitle, state.storyDescription].every(validText) ||
        (state.storyCharacters != null && (!Array.isArray(state.storyCharacters) ||
            !state.storyCharacters.every(ch => ch && validText(ch.name) && validText(ch.description)))) ||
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

    // The SPA can use browser speech or Realtime, but the server generates
    // downloadable speech through the Audio Speech API. Use server defaults in that case.
    const useServerSpeech = typeof settings.openaiTTSModel !== 'string' || !settings.openaiTTSModel || settings.openaiTTSModel === 'browser-voice'
        || settings.openaiTTSModel.startsWith('gpt-realtime');
    const config = {
        title: outline.title,
        language: settings.language || null,
        storyIdea: settings.storyPrompt || '',
        model: settings.chapterModel || settings.model || serverConfig.chatModel || DEFAULT_CHAT_MODEL,
        temperature: settings.temperature !== undefined ? settings.temperature : (serverConfig.temperature !== undefined ? serverConfig.temperature : DEFAULT_TEMPERATURE),
        outlinePrompt: settings.outlineSystemPrompt || serverConfig.outlinePrompt || DEFAULT_OUTLINE_PROMPT,
        chapterPrompt: settings.chapterSystemPrompt || serverConfig.chapterPrompt || DEFAULT_CHAPTER_PROMPT,
        ttsModel: (!useServerSpeech && settings.openaiTTSModel) || serverConfig.ttsModel || DEFAULT_TTS_MODEL,
        voice: (!useServerSpeech && settings.openaiVoice) || serverConfig.voice || DEFAULT_VOICE,
        ttsInstructions: settings.openaiInstructions || ''
    };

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
            await writeFileAtomic(paths.outline, JSON.stringify(outline, null, 2), 'utf8');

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
    serveCoverImage,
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

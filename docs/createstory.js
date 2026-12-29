// Business logic and AI access for story generation
// This module contains no DOM manipulation - only pure functions that work with strings and data structures

const defaultmodel = "gpt-5.1";

const OUTLINE_SCHEMA_URL = './schemas/story-outline.schema.json';
let cachedOutlineSchema = null;

function checkRequestSignal(signal) {
    if (signal?.aborted) {
        throw signal.reason || new DOMException('Request cancelled', 'AbortError');
    }
}

// Cache only a successfully loaded schema, not a rejected or abandoned promise.
async function loadOutlineSchema(signal) {
    checkRequestSignal(signal);
    if (cachedOutlineSchema) return cachedOutlineSchema;
    const response = await fetch(OUTLINE_SCHEMA_URL, {signal});
    if (!response.ok) throw new Error(`Could not load outline schema: ${response.status}`);
    const schema = await response.json();
    checkRequestSignal(signal);
    cachedOutlineSchema = schema;
    return schema;
}


/**
 * Call OpenAI Chat Completions API
 * @param {string} apiKey - OpenAI API key
 * @param {Array<{role: string, content: string}>} messages - Chat messages
 * @param {Object} opts - Optional parameters (model, temperature, max_tokens, response_format, signal)
 * @returns {Promise<string>} - Response text from OpenAI
 */
async function callOpenAI(apiKey, messages, opts = {}) {
    const body = {
        model: opts.model || defaultmodel,
        messages: messages,
        temperature: opts.temperature ?? 1,
        max_completion_tokens: typeof opts.max_tokens === 'number' ? opts.max_tokens : 10240,
    };

    // Add response_format if specified (for JSON mode)
    if (opts.response_format) {
        body.response_format = opts.response_format;
    }

    let request = {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: opts.signal,
    };
    window.logOpenAIRequest?.('POST', '/v1/chat/completions', body);
    const resp = await fetch('https://api.openai.com/v1/chat/completions', request);

    if (!resp.ok) {
        const text = await resp.text();
        let msg = `Error ${resp.status} : ${resp.statusText}, OpenAI response: ${text}`;
        try {
            const json = JSON.parse(text);
            msg = json.error?.message || msg;
        } catch {
        }
        console.error('OpenAI API error', msg, resp);
        throw new Error(msg);
    }

    const json = await resp.json();
    console.log('AI call result', json);
    const content = json.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new Error('Invalid response from OpenAI');

    return content;
}

/**
 * Get language instruction for AI based on language code
 * @param {string|null} languageCode - Language code (e.g., 'en', 'de', 'fr', 'es')
 * @returns {string|null} - Language instruction text or null
 */
function getLanguageInstruction(languageCode) {
    if (!languageCode) return '';
    // crude mapping for display name
    const map = {en: 'English', de: 'German', fr: 'French', es: 'Spanish'};
    const name = map[languageCode] || languageCode;
    return `Respond in ${name} (${languageCode}).`;
}

/**
 * Generate story outline using AI with structured JSON output
 * @param {string} apiKey - OpenAI API key
 * @param {string} storyPrompt - User's story idea
 * @param {string} systemPrompt - System prompt for outline generation
 * @param {string|null} languageCode - Optional language code
 * @param {string|null} model - Optional model name (defaults to defaultmodel)
 * @param {Object} options - Optional {signal: AbortSignal}
 * @returns {Promise<Object>} - Book concept and formatted chapter plan
 */
async function generateOutline(apiKey, storyPrompt, systemPrompt, languageCode = null, model = null, {signal} = {}) {
    // Identical requests can converge on the same obvious plot even with sampling.
    // Vary the brainstorming angle, without carrying forward any previous story
    // or imposing a specific motif on the user's idea.
    const angles = [
        'an unexpected cause behind the central conflict',
        'a surprising relationship between the characters',
        'a distinctive location or social environment',
        'a difficult choice with conflicting goals',
        'an unusual chain of cause and effect',
        'a reversal of an initial assumption',
        'a hidden constraint on the main characters',
        'a striking contrast between appearance and reality',
        'an unexpected consequence of an ordinary decision',
        'a fresh perspective on the central events'
    ];
    const angle = angles[Math.floor(Math.random() * angles.length)];
    const variation = 'Develop a fresh, original plot rather than the most obvious premise. '
        + 'Consider several different possible plots before choosing one. '
        + 'For this generation, use the following as a loose brainstorming angle, only if compatible '
        + 'with the user’s story idea and all explicit requirements: ' + angle
        + '. Do not mention this brainstorming instruction in the output.';
    const result = await BookOutline.generate({
        schema: await loadOutlineSchema(signal),
        storyPrompt,
        systemPrompt,
        languageInstruction: getLanguageInstruction(languageCode),
        brainstorming: variation,
        complete(messages, responseFormat) {
            checkRequestSignal(signal);
            return callOpenAI(apiKey, messages, {response_format: responseFormat, model: model || defaultmodel, signal});
        }
    });
    return {
        ...result,
        chapters: result.chapters.map(chapter => ({
            title: chapter.chaptertitle,
            description: chapter.chaptershortdescription,
            details: chapter.chapterdetails,
            chapterText: null
        }))
    };
}

/**
 * Generate a single chapter using AI
 * @param {string} apiKey - OpenAI API key
 * @param {Object} chapterInfo - Chapter information {title: string, description: string, details: string}
 * @param {string} systemPrompt - System prompt for chapter generation
 * @param {Array<{title: string, description: string, chapterText: string|null}>} priorChapters - Previous chapters for context
 * @param {string} storyPrompt - Original story prompt
 * @param {string|null} languageCode - Optional language code
 * @param {Object|null} bookMetadata - Story and character context from the outline
 * @param {string|null} model - Optional model name (defaults to defaultmodel)
 * @param {Object} options - Optional {signal: AbortSignal}
 * @returns {Promise<string>} - Generated chapter text
 */
async function generateChapter(apiKey, chapterInfo, systemPrompt, priorChapters = [], storyPrompt, languageCode = null, bookMetadata = null, model = null, {signal} = {}) {
    const messages = [];
    const langInstr = getLanguageInstruction(languageCode);

    messages.push({
        role: 'system', content: systemPrompt
            + `\n\n${langInstr}`
            + BookOutline.chapterContext(bookMetadata, storyPrompt)
    });

    // Add prior chapters as context
    for (const prev of priorChapters) {
        if (!prev) continue;
        messages.push({role: 'user', content: `Chapter: ${prev.title}\nDescription: ${prev.description}`});
        if (prev.chapterText) {
            messages.push({role: 'assistant', content: normalizeChapterBody(prev.chapterText, prev.title, prev.description)});
        }
    }

    // Request the current chapter with details if available
    let userContent = `Chapter: ${chapterInfo.title}\nDescription: ${chapterInfo.description}`;
    if (chapterInfo.details) {
        userContent += `\nDetails: ${chapterInfo.details}`;
    }
    messages.push({role: 'user', content: userContent});

    const response = await callOpenAI(apiKey, messages, {
        model: model || defaultmodel,
        signal
    });
    return normalizeChapterBody(response || '', chapterInfo.title, chapterInfo.description);
}

/**
 * Fetch all model ids the API key can access from OpenAI GET /v1/models.
 * @param {string} apiKey - OpenAI API key
 * @returns {Promise<string[]>} - Model ids sorted newest-looking names first
 */
async function fetchModelIds(apiKey) {
    window.logOpenAIRequest?.('GET', '/v1/models');
    const resp = await fetch('https://api.openai.com/v1/models', {
        method: 'GET',
        headers: {'Authorization': `Bearer ${apiKey}`},
    });
    if (!resp.ok) {
        const text = await resp.text();
        let msg = `Error ${resp.status} : ${resp.statusText}, OpenAI response: ${text}`;
        try {
            msg = JSON.parse(text).error?.message || msg;
        } catch {
        }
        throw new Error(msg);
    }
    const json = await resp.json();
    return (json.data || [])
        .map(m => m.id)
        .filter(id => typeof id === 'string')
        .sort((a, b) => b.localeCompare(a, undefined, {numeric: true}));
}

/**
 * Chat/reasoning models usable for story generation: drops TTS, transcription, image,
 * embedding, moderation, realtime, etc.
 * @param {string} apiKey - OpenAI API key
 * @returns {Promise<string[]>}
 */
async function fetchChatModels(apiKey) {
    const excluded = /(tts|whisper|transcribe|audio|realtime|image|dall-e|embedding|moderation|search|computer-use|sora|davinci|babbage|codex)/i;
    const chatLike = /^(gpt-|o\d|chatgpt-)/i;
    return (await fetchModelIds(apiKey)).filter(id => chatLike.test(id) && !excluded.test(id));
}

/**
 * Text-to-speech models (ids containing "tts").
 * @param {string} apiKey - OpenAI API key
 * @returns {Promise<string[]>}
 */
async function fetchTTSModels(apiKey) {
    return (await fetchModelIds(apiKey)).filter(id => /tts/i.test(id));
}

const STORY_OUTLINE_TOOL_NAME = 'get_story_outline';
const CHANGE_ELEMENT_TOOL_NAME = 'change_element';
const REPLACE_IN_ELEMENT_TOOL_NAME = 'replace_in_element';
const CHAT_MAX_TOOL_ROUNDS = 8;

// Empty for now: no system message is sent. Set this to a non-empty string to send one
// (the language instruction is appended to it).
const CHAT_SYSTEM_PROMPT = '';

/**
 * Call OpenAI Responses API (POST /v1/responses)
 * @param {string} apiKey - OpenAI API key
 * @param {Object} body - Request body for the Responses API
 * @param {Object} opts - Optional {signal: AbortSignal}
 * @returns {Promise<Object>} - Parsed JSON response
 */
async function callOpenAIResponses(apiKey, body, opts = {}) {
    const request = {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: opts.signal,
    };
    window.logOpenAIRequest?.('POST', '/v1/responses', body);
    const resp = await fetch('https://api.openai.com/v1/responses', request);

    if (!resp.ok) {
        const text = await resp.text();
        let msg = `Error ${resp.status} : ${resp.statusText}, OpenAI response: ${text}`;
        try {
            const json = JSON.parse(text);
            msg = json.error?.message || msg;
        } catch {
        }
        console.error('OpenAI Responses API error', msg, resp);
        throw new Error(msg);
    }

    const json = await resp.json();
    console.log('AI responses call result', json);
    return json;
}

/**
 * Extract the output text from a Responses API result.
 * @param {Object} json - Parsed Responses API result
 * @returns {string}
 */
function extractResponsesText(json) {
    if (typeof json.output_text === 'string') return json.output_text;
    const parts = [];
    for (const item of json.output || []) {
        if (item.type !== 'message') continue;
        for (const c of item.content || []) {
            if (c.type === 'output_text' && typeof c.text === 'string') parts.push(c.text);
        }
    }
    return parts.join('');
}

/**
 * Answer one user message about the story. Each call is stateless: the request contains a
 * faked get_story_outline function call with its result (the outline), followed by the user
 * message. The model may call the editing tools (possibly several
 * calls in parallel); each call is answered via opts.onToolCall and the loop continues until
 * the model returns text.
 * @param {string} apiKey - OpenAI API key
 * @param {Object} outlineToolOutput - Outline object returned by the faked tool call
 * @param {string} userMessage - The user's message
 * @param {string|null} languageCode - Optional language code
 * @param {string|null} model - Optional model name (defaults to defaultmodel)
 * @param {Object} opts - Optional signal, chapter text flag, tool handler, and onToolTrace callback
 * @returns {Promise<string>} - Assistant reply text
 */
async function chatAboutStory(apiKey, outlineToolOutput, userMessage, languageCode = null, model = null, opts = {}) {
    const callId = 'call_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
    const langInstr = getLanguageInstruction(languageCode);
    const outlineDescription = opts.includeChapterTexts
        ? 'Returns the story outline, including the book concept, storyDetails, characterDetails, chapter details, and generated chapter texts.'
        : 'Returns the story outline, including the book concept, storyDetails, characterDetails, and chapter details.';
    const changeDescription = 'Replaces a whole text field of the story outline (the JSON returned by get_story_outline). '
        + 'Use replace_in_element for small edits within a field. '
        + 'Change one field per call; several calls may be made in parallel. '
        + 'path: the path of the field, e.g. title, subtitle, description, storyDetails, characters[2].name, characters[2].description, characters[2].characterDetails, '
        + 'chapters[0].chaptertitle, chapters[0].chaptershortdescription, chapters[0].chapterdetails'
        + (opts.includeChapterTexts ? ', chapters[0].chaptertext' : '') + '. '
        + 'text: the new text for that field only. Concept field paths: ' + Object.keys(BookOutline.conceptFields).join(', ') + '.';

    const systemMessage = CHAT_SYSTEM_PROMPT
        ? CHAT_SYSTEM_PROMPT + (langInstr ? '\n\n' + langInstr : '')
        : '';

    const input = [
        {type: 'function_call', call_id: callId, name: STORY_OUTLINE_TOOL_NAME, arguments: '{}'},
        {type: 'function_call_output', call_id: callId, output: JSON.stringify(outlineToolOutput)},
        {role: 'user', content: userMessage},
    ];

    for (let round = 0; round < CHAT_MAX_TOOL_ROUNDS; round++) {
        checkRequestSignal(opts.signal);
        const body = {
            model: model || defaultmodel,
            // Omitted entirely when there is no system message
            ...(systemMessage ? {instructions: systemMessage} : {}),
            input: input,
            // Responses may contain multiple function_call items in one turn.
            parallel_tool_calls: true,
            // The seeded outline call is part of the input. The model can call the editing tools.
            tools: [
                {
                    type: 'function',
                    name: STORY_OUTLINE_TOOL_NAME,
                    description: outlineDescription,
                    parameters: {type: 'object', properties: {}, required: [], additionalProperties: false},
                    strict: true,
                },
                {
                    type: 'function',
                    name: CHANGE_ELEMENT_TOOL_NAME,
                    description: changeDescription,
                    parameters: {
                        type: 'object',
                        properties: {
                            path: {type: 'string', description: 'Path of the field to change, e.g. chapters[0].chapterdetails'},
                            text: {type: 'string', description: 'The new text for the field'},
                        },
                        required: ['path', 'text'],
                        additionalProperties: false,
                    },
                    strict: true,
                },
                {
                    type: 'function',
                    name: REPLACE_IN_ELEMENT_TOOL_NAME,
                    description: 'Replaces exact text within one story field. Use this for localized edits without resending the full field. '
                        + 'The tool fails if the search text is absent or if unique is true and more than one match exists.',
                    parameters: {
                        type: 'object',
                        properties: {
                            path: {
                                type: 'string',
                                description: opts.includeChapterTexts
                                    ? 'The field path, for example chapters[0].chaptertext.'
                                    : 'The field path, for example chapters[0].chapterdetails.'
                            },
                            search: {type: 'string', description: 'The exact nonempty text to find, including case and whitespace.'},
                            replacement: {type: 'string', description: 'The literal replacement. An empty string deletes the match.'},
                            unique: {
                                type: 'boolean',
                                description: 'True requires exactly one match. False replaces all occurrences.'
                            }
                        },
                        required: ['path', 'search', 'replacement', 'unique'],
                        additionalProperties: false,
                    },
                    strict: true,
                },
            ],
            tool_choice: {
                type: 'allowed_tools',
                mode: 'auto',
                tools: [
                    {type: 'function', name: CHANGE_ELEMENT_TOOL_NAME},
                    {type: 'function', name: REPLACE_IN_ELEMENT_TOOL_NAME}
                ],
            },
            store: false,
        };

        const json = await callOpenAIResponses(apiKey, body, {signal: opts.signal});
        checkRequestSignal(opts.signal);
        const calls = (json.output || []).filter(item => item.type === 'function_call').map(item => ({
            type: 'function_call', call_id: item.call_id, name: item.name, arguments: item.arguments || '{}'
        }));
        if (calls.length === 0) {
            const text = extractResponsesText(json);
            if (!text) throw new Error('Invalid response from OpenAI');
            return text.trim();
        }

        // Echo the calls, then answer each one (calls of one response may come in parallel)
        input.push(...calls);
        for (const call of calls) opts.onToolTrace?.(call);
        // Execute local mutations in order; the API may still return several calls in one response.
        for (const call of calls) {
            checkRequestSignal(opts.signal);
            let output;
            try {
                output = opts.onToolCall
                    ? await opts.onToolCall(call.name, call.arguments)
                    : JSON.stringify({error: `tool ${call.name} is not available here`});
            } catch (e) {
                if (e?.name === 'AbortError') throw e;
                output = JSON.stringify({error: e?.message || String(e)});
            }
            checkRequestSignal(opts.signal);
            const result = String(output);
            input.push({type: 'function_call_output', call_id: call.call_id, output: result});
            opts.onToolTrace?.({...call, output: result});
        }
    }
    throw new Error(`The model made more than ${CHAT_MAX_TOOL_ROUNDS} rounds of tool calls`);
}

// Export functions for use in app.js
window.StoryGenerator = {
    callOpenAI,
    callOpenAIResponses,
    getLanguageInstruction,
    generateOutline,
    generateChapter,
    chatAboutStory,
    fetchChatModels,
    fetchTTSModels,
};

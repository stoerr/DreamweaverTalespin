// Business logic and AI access for story generation
// This module contains no DOM manipulation - only pure functions that work with strings and data structures

const defaultmodel = "gpt-5.1";

/**
 * Call OpenAI Chat Completions API
 * @param {string} apiKey - OpenAI API key
 * @param {Array<{role: string, content: string}>} messages - Chat messages
 * @param {Object} opts - Optional parameters (model, temperature, max_tokens, response_format)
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
    };
    const resp = await fetch('https://api.openai.com/v1/chat/completions', request);

    if (!resp.ok) {
        const text = await resp.text();
        let msg = `Error ${resp.status} : ${resp.statusText}, OpenAI response: ${text}`;
        try {
            const json = JSON.parse(text);
            msg = json.error?.message || msg;
        } catch {
        }
        console.error('OpenAI API error', msg, resp, request);
        throw new Error(msg);
    }

    const json = await resp.json();
    console.log('AI call', body, json);
    const content = json.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new Error('Invalid response from OpenAI');

    return content;
}

/**
 * Parse outline text (JSON or fallback to legacy format) into structured data
 * @param {string} text - Raw outline text from AI (JSON or legacy line format)
 * @returns {{title: string|null, subtitle: string|null, description: string|null, characters: Array<{name: string, description: string}>|null, chapters: Array<{title: string, description: string, details: string, chapterText: null}>}} - Parsed outline with title and entries
 */
function parseOutline(text) {
    // Try to parse as JSON first
    try {
        const json = JSON.parse(text);
        if (json && json.chapters && Array.isArray(json.chapters)) {
            // Structured JSON format
            const entries = json.chapters.map(ch => ({
                title: ch.chaptertitle || ch.title || 'Untitled',
                description: ch.chaptershortdescription || ch.description || '',
                details: ch.chapterdetails || '',
                chapterText: null
            }));
            return {
                title: json.title || null,
                subtitle: json.subtitle || null,
                description: json.description || null,
                characters: json.characters || null,
                chapters: entries
            };
        }
    } catch (e) {
        // Not JSON or invalid format, fall through to legacy parsing
    }

    // Legacy format: lines like "1. Title - description"
    const lines = (text || '').split('\n').map(l => l.trim()).filter(l => l);
    const entries = [];
    for (const line of lines) {
        // Remove leading numbering like "1." or "1)"
        const m = line.match(/^\s*(\d+)\s*[.)]?\s*(.*)$/);
        let rest = line;
        if (m) rest = m[2];
        // Split title and description by ' - ' or ' — ' or ':'
        let title = rest;
        let description = '';
        const sepMatch = rest.match(/^(.*?)\s*[-—:|]\s*(.*)$/);
        if (sepMatch) {
            title = sepMatch[1].trim();
            description = sepMatch[2].trim();
        }
        entries.push({title, description, details: '', chapterText: null});
    }
    return {
        title: null,
        subtitle: null,
        description: null,
        characters: null,
        chapters: entries
    };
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
 * @returns {Promise<{title: string|null, subtitle: string|null, description: string|null, characters: Array<{name: string, description: string}>|null, chapters: Array<{title: string, description: string, details: string, chapterText: null}>}>} - Generated outline with title
 */
async function generateOutline(apiKey, storyPrompt, systemPrompt, languageCode = null, model = null) {
    const messages = [];
    const langInstr = getLanguageInstruction(languageCode);

    messages.push({role: 'system', content: systemPrompt + '\n\n' + langInstr});
    messages.push({role: 'user', content: storyPrompt});

    // Define JSON Schema for structured output
    const responseFormat = {
        type: "json_schema",
        json_schema: {
            name: "story_outline",
            strict: true,
            schema: {
                type: "object",
                properties: {
                    title: {
                        type: "string",
                        description: "The title of the book"
                    },
                    subtitle: {
                        type: "string",
                        description: "The subtitle of the book"
                    },
                    description: {
                        type: "string",
                        description: "A short description of the book (2-3 sentences)"
                    },
                    characters: {
                        type: "array",
                        description: "List of main characters in the story",
                        minItems: 1,
                        items: {
                            type: "object",
                            properties: {
                                name: {
                                    type: "string",
                                    description: "Character name"
                                },
                                description: {
                                    type: "string",
                                    description: "A description of main character traits. One paragraph."
                                }
                            },
                            required: ["name", "description"],
                            additionalProperties: false
                        }
                    },
                    chapters: {
                        type: "array",
                        minItems: 1,
                        items: {
                            type: "object",
                            properties: {
                                chaptertitle: {
                                    type: "string",
                                    description: "Title of the chapter"
                                },
                                chaptershortdescription: {
                                    type: "string",
                                    description: "One sentence short description of the chapter starting with where"
                                },
                                chapterdetails: {
                                    type: "string",
                                    description: "One paragraph detailed description of the chapter, including what happens and who is involved"
                                }
                            },
                            required: ["chaptertitle", "chaptershortdescription", "chapterdetails"],
                            additionalProperties: false
                        }
                    }
                },
                required: ["title", "subtitle", "description", "characters", "chapters"],
                additionalProperties: false
            }
        }
    };

    const text = await callOpenAI(apiKey, messages, {
        response_format: responseFormat,
        model: model || defaultmodel
    });

    return parseOutline(text);
}

/**
 * Generate a single chapter using AI
 * @param {string} apiKey - OpenAI API key
 * @param {Object} chapterInfo - Chapter information {title: string, description: string, details: string}
 * @param {string} systemPrompt - System prompt for chapter generation
 * @param {Array<{title: string, description: string, chapterText: string|null}>} priorChapters - Previous chapters for context
 * @param {string} storyPrompt - Original story prompt
 * @param {string|null} languageCode - Optional language code
 * @param {Object|null} bookMetadata - Book metadata {title: string, subtitle: string, description: string, characters: Array}
 * @param {string|null} model - Optional model name (defaults to defaultmodel)
 * @returns {Promise<string>} - Generated chapter text
 */
async function generateChapter(apiKey, chapterInfo, systemPrompt, priorChapters = [], storyPrompt, languageCode = null, bookMetadata = null, model = null) {
    const messages = [];
    const langInstr = getLanguageInstruction(languageCode);

    let contextInfo = "";

    // Add book metadata as JSON context if available
    if (bookMetadata && (bookMetadata.subtitle || bookMetadata.description || bookMetadata.characters)) {
        contextInfo += '\n\nBook context:\n```json\n' + JSON.stringify({
            title: bookMetadata.title,
            subtitle: bookMetadata.subtitle,
            description: bookMetadata.description,
            characters: bookMetadata.characters
        }, null, 2) + '\n```';
    }
    contextInfo = `${contextInfo}\n\nThe story prompt is: ${storyPrompt}`

    messages.push({
        role: 'system', content: systemPrompt
            + `\n\n${langInstr}`
            + contextInfo
    });

    // Add prior chapters as context
    for (const prev of priorChapters) {
        if (!prev) continue;
        let prevUser = `Chapter: ${prev.title}\nDescription: ${prev.description}`;
        if (prev.details) prevUser += `\nDetails: ${prev.details}`;
        messages.push({role: 'user', content: prevUser});
        if (prev.chapterText) {
            messages.push({role: 'assistant', content: prev.chapterText});
        }
    }

    // Request the current chapter with details if available
    let userContent = `Chapter: ${chapterInfo.title}\nDescription: ${chapterInfo.description}`;
    if (chapterInfo.details) {
        userContent += `\nDetails: ${chapterInfo.details}`;
    }
    messages.push({role: 'user', content: userContent});

    const response = await callOpenAI(apiKey, messages, {
        model: model || defaultmodel
    });
    return (response || '').trim();
}

/**
 * Fetch all model ids the API key can access from OpenAI GET /v1/models.
 * @param {string} apiKey - OpenAI API key
 * @returns {Promise<string[]>} - Model ids sorted newest-looking names first
 */
async function fetchModelIds(apiKey) {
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
    const resp = await fetch('https://api.openai.com/v1/responses', request);

    if (!resp.ok) {
        const text = await resp.text();
        let msg = `Error ${resp.status} : ${resp.statusText}, OpenAI response: ${text}`;
        try {
            const json = JSON.parse(text);
            msg = json.error?.message || msg;
        } catch {
        }
        console.error('OpenAI Responses API error', msg, resp, request);
        throw new Error(msg);
    }

    const json = await resp.json();
    console.log('AI responses call', body, json);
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
 * message. The model may call get_story_outline again or change_element (possibly several
 * calls in parallel); each call is answered via opts.onToolCall and the loop continues until
 * the model returns text.
 * @param {string} apiKey - OpenAI API key
 * @param {Object} outlineToolOutput - Outline object returned by the faked tool call
 * @param {string} userMessage - The user's message
 * @param {string|null} languageCode - Optional language code
 * @param {string|null} model - Optional model name (defaults to defaultmodel)
 * @param {Object} opts - Optional {signal: AbortSignal, includeChapterTexts: boolean,
 *     onToolCall: (name, argumentsJson) => string|Promise<string>}
 * @returns {Promise<string>} - Assistant reply text
 */
async function chatAboutStory(apiKey, outlineToolOutput, userMessage, languageCode = null, model = null, opts = {}) {
    const callId = 'call_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
    const langInstr = getLanguageInstruction(languageCode);
    const outlineDescription = opts.includeChapterTexts
        ? 'Returns the current story outline (title, subtitle, description, characters and the chapter titles, short descriptions, details and the chapter texts generated so far).'
        : 'Returns the current story outline (title, subtitle, description, characters and the chapter titles, short descriptions and details). Chapter texts are not included.';
    const changeDescription = 'Changes one text field of the story outline (the JSON returned by get_story_outline). '
        + 'Change one field per call; several calls may be made in parallel. '
        + 'path: the path of the field, e.g. title, subtitle, description, characters[2].name, characters[2].description, '
        + 'chapters[0].chaptertitle, chapters[0].chaptershortdescription, chapters[0].chapterdetails'
        + (opts.includeChapterTexts ? ', chapters[0].chaptertext' : '') + '. '
        + 'text: the new text for that field only.';

    const systemMessage = CHAT_SYSTEM_PROMPT
        ? CHAT_SYSTEM_PROMPT + (langInstr ? '\n\n' + langInstr : '')
        : '';

    const input = [
        {type: 'function_call', call_id: callId, name: STORY_OUTLINE_TOOL_NAME, arguments: '{}'},
        {type: 'function_call_output', call_id: callId, output: JSON.stringify(outlineToolOutput)},
        {role: 'user', content: userMessage},
    ];

    for (let round = 0; round < CHAT_MAX_TOOL_ROUNDS; round++) {
        const body = {
            model: model || defaultmodel,
            // Omitted entirely when there is no system message
            ...(systemMessage ? {instructions: systemMessage} : {}),
            input: input,
            // The fake get_story_outline tool is declared so the faked call in input is valid,
            // but allowed_tools below restricts the model to change_element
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
            ],
            tool_choice: {
                type: 'allowed_tools',
                mode: 'auto',
                tools: [{type: 'function', name: CHANGE_ELEMENT_TOOL_NAME}],
            },
            store: false,
        };

        const json = await callOpenAIResponses(apiKey, body, {signal: opts.signal});
        const calls = (json.output || []).filter(item => item.type === 'function_call');
        if (calls.length === 0) {
            const text = extractResponsesText(json);
            if (!text) throw new Error('Invalid response from OpenAI');
            return text.trim();
        }

        // Echo the calls, then answer each one (calls of one response may come in parallel)
        input.push(...calls.map(c => ({
            type: 'function_call', call_id: c.call_id, name: c.name, arguments: c.arguments || '{}'
        })));
        for (const c of calls) {
            let output;
            try {
                output = opts.onToolCall
                    ? await opts.onToolCall(c.name, c.arguments || '{}')
                    : JSON.stringify({error: `tool ${c.name} is not available here`});
            } catch (e) {
                if (e?.name === 'AbortError') throw e;
                output = JSON.stringify({error: e?.message || String(e)});
            }
            input.push({type: 'function_call_output', call_id: c.call_id, output: String(output)});
        }
    }
    throw new Error(`The model made more than ${CHAT_MAX_TOOL_ROUNDS} rounds of tool calls`);
}

// Export functions for use in app.js
window.StoryGenerator = {
    callOpenAI,
    callOpenAIResponses,
    parseOutline,
    getLanguageInstruction,
    generateOutline,
    generateChapter,
    chatAboutStory,
    fetchChatModels,
    fetchTTSModels,
};

const https = require('https');
const fs = require('fs/promises');
const path = require('path');
const {setTimeout: delay} = require('timers/promises');
const {Connection, splitText, NarrationStats} = require('../docs/realtime-speech');
const {assertSupportedRuntime} = require('./runtime');

const DEFAULT_TTS_MODEL = 'gpt-realtime-2.1-mini';
const DEFAULT_VOICE = 'marin';
const REALTIME_VOICES = new Set(['alloy', 'ash', 'ballad', 'cedar', 'coral', 'echo', 'marin', 'sage', 'shimmer', 'verse']);

function normalizeSpeechModel(model) {
    // Existing server.conf and story configs may still name retired Speech API models.
    return typeof model === 'string' && model.startsWith('gpt-realtime') ? model : DEFAULT_TTS_MODEL;
}

function normalizeSpeechVoice(voice) {
    return REALTIME_VOICES.has(voice) ? voice : DEFAULT_VOICE;
}

function getApiKey() {
    const key = process.env.OPENAI_API_KEY;
    if (!key) throw new Error('Missing OPENAI_API_KEY environment variable');
    return key;
}

function performRequest(path, payload, expectBinary, extraHeaders) {
    return new Promise((resolve, reject) => {
        const apiKey = getApiKey();
        const data = JSON.stringify(payload);

        const options = {
            hostname: 'api.openai.com',
            path: path,
            method: 'POST',
            headers: Object.assign({
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(data),
                'Authorization': 'Bearer ' + apiKey
            }, extraHeaders || {})
        };

        const req = https.request(options, (res) => {
            const requestId = res.headers['x-request-id'] || 'unknown';
            const context = path + ' HTTP ' + res.statusCode + ' (request ID ' + requestId + ')';
            res.on('error', reject);
            res.on('aborted', () => reject(new Error(context + ' response aborted before completion')));
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => {
                const buffer = Buffer.concat(chunks);
                const contentType = res.headers['content-type'] || '';

                if (res.statusCode < 200 || res.statusCode >= 300) {
                    let msg = 'OpenAI request failed: ' + context;
                    if (contentType.indexOf('application/json') >= 0) {
                        try {
                            const parsed = JSON.parse(buffer.toString('utf8'));
                            if (parsed && parsed.error && parsed.error.message) msg += ': ' + parsed.error.message;
                        } catch (e) {
                            msg = msg + ' ' + buffer.toString('utf8');
                        }
                    } else {
                        msg = msg + ' ' + buffer.toString('utf8');
                    }
                    // Keep API keys out of log messages even if the API echoes one.
                    reject(new Error(msg.split(apiKey).join('[redacted]')));
                    return;
                }

                if (expectBinary) {
                    resolve(buffer);
                    return;
                }

                const text = buffer.toString('utf8');
                if (contentType.indexOf('application/json') >= 0) {
                    try {
                        resolve(JSON.parse(text));
                        return;
                    } catch (e) {
                        reject(new Error('Failed to parse JSON response: ' + e.message));
                        return;
                    }
                }
                resolve(text);
            });
        });

        // Bound the entire call, including connection setup and the response body.
        const deadline = setTimeout(() => {
            const error = new Error(path + ' timed out after five minutes');
            error.code = 'ETIMEDOUT';
            reject(error);
            req.destroy(error);
        }, 300000);
        req.once('close', () => clearTimeout(deadline));
        req.on('error', reject);
        req.write(data);
        req.end();
    });
}

async function callChatCompletions(messages, opts) {
    const body = {
        model: opts && opts.model ? opts.model : 'gpt-5.1',
        messages: messages,
        temperature: opts && opts.temperature !== undefined ? opts.temperature : 1,
        max_completion_tokens: opts && opts.maxTokens ? opts.maxTokens : 10240
    };
    if (opts && opts.response_format) body.response_format = opts.response_format;
    if (opts && opts.service_tier) body.service_tier = opts.service_tier;

    const response = await performRequest('/v1/chat/completions', body, false, null);
    const message = response && response.choices && response.choices[0] && response.choices[0].message;
    if (!message || typeof message.content !== 'string') {
        throw new Error('Invalid response from OpenAI chat completions');
    }
    return message.content;
}

// Match the SPA: independent 500–1000 character narration segments.
// Return only validated raw PCM; it will be MP3-encoded once for the whole chapter.
async function textToSpeech(text, opts = {}) {
    // Missing runtime APIs cannot recover through retries or client-secret requests.
    assertSupportedRuntime();
    const key = getApiKey();
    const model = normalizeSpeechModel(opts.model);
    const voice = normalizeSpeechVoice(opts.voice);
    const chunks = splitText(text);
    if (!chunks.length) throw new Error('No readable chapter text');
    const prompt = (await fs.readFile(path.join(__dirname, '../docs/prompts/realtime-speech.md'), 'utf8')).trim();
    if (!prompt) throw new Error('Realtime speech prompt is empty');
    const parts = [];
    const stats = new NarrationStats(opts.label || 'server narration', chunks.length);
    let outcome = 'failed';
    let connection = null;
    let controller = null;
    try {
        for (const [index, chunk] of chunks.entries()) {
            for (let attempt = 0; ; attempt++) {
                if (!connection || connection.closed) controller = new AbortController();
                const deadline = setTimeout(() => controller.abort(new Error('Realtime speech timed out after five minutes')), 300000);
                try {
                    if (!connection || connection.closed) {
                        connection = await Connection.open(key, model, voice, opts.instructions, controller.signal, prompt);
                    }
                    const buffers = [];
                    await connection.speak(chunk.text, bytes => buffers.push(bytes), {stats, segment: index + 1});
                    parts.push(Buffer.concat(buffers));
                    break;
                } catch (error) {
                    // Discard any partial/repeated response; keep successfully completed segments.
                    controller.abort();
                    connection?.close();
                    connection = null;
                    if (attempt >= 2) {
                        throw new Error(('Realtime speech failed: ' + (error?.message || String(error))).split(key).join('[redacted]'));
                    }
                    console.warn('Realtime narration retry ' + (attempt + 1) + '/2: ' +
                        (error?.message || String(error)).split(key).join('[redacted]'));
                    await delay((attempt + 1) * 1000);
                } finally {
                    clearTimeout(deadline);
                }
            }
        }
        outcome = 'completed';
        return parts;
    } finally {
        connection?.close();
        controller?.abort();
        stats.logSummary(outcome);
    }
}

async function generateImage(prompt, opts) {
    const body = {
        model: (opts && opts.model) || 'gpt-image-2.5-flare',
        prompt: prompt,
        size: (opts && opts.size) || '1024x1024',
        quality: opts?.quality,
        output_format: 'jpeg'
    };
    const references = opts?.references || [];
    if (references.length) {
        body.images = references.map(image => ({image_url: 'data:image/jpeg;base64,' + image.toString('base64')}));
    }
    const endpoint = references.length ? '/v1/images/edits' : '/v1/images/generations';
    const response = await performRequest(endpoint, body, false, null);
    const entry = response && response.data && response.data[0];
    const b64 = entry && entry.b64_json;
    if (b64) {
        const image = Buffer.from(b64, 'base64');
        if (image.length < 3 || image.toString('hex', 0, 3) !== 'ffd8ff') {
            throw new Error('Expected JPEG data from OpenAI image generation');
        }
        return image;
    }
    if (entry && entry.url) throw new Error('Image generation returned URL, expected base64 content');
    throw new Error('Invalid response from OpenAI image generation');
}

module.exports = {
    callChatCompletions,
    textToSpeech,
    normalizeSpeechModel,
    normalizeSpeechVoice,
    DEFAULT_TTS_MODEL,
    DEFAULT_VOICE,
    generateImage
};

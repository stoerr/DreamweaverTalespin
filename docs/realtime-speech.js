// Shared Realtime text-to-speech transport and browser PCM playback.
// The account API key is used only for the HTTPS client-secret request.
// All WebSocket requests use the short-lived secret and contain text only.
(() => {
    const SAMPLE_RATE = 24000;
    const MAX_TEXT_LENGTH = 1000;
    const TIMEOUT_MS = 120000;
    let narrationPrompt = null;

    async function loadNarrationPrompt(signal) {
        if (narrationPrompt) return narrationPrompt;
        const response = await fetch('./prompts/realtime-speech.md', {signal});
        if (!response.ok) throw new Error('Could not load Realtime speech prompt (HTTP ' + response.status + ')');
        const text = (await response.text()).trim();
        if (!text) throw new Error('Realtime speech prompt is empty');
        narrationPrompt = text;
        return text;
    }

    function splitText(text, start = 0) {
        const chunks = [];
        // Never put multiple paragraphs in the same model response: a repeated
        // line in a dialogue is an independent occurrence, not a pattern to continue.
        const separators = /\r?\n(?:\s*\r?\n)+/g;
        separators.lastIndex = start;
        let match;
        function appendParagraph(limit) {
            while (start < limit) {
                let end = Math.min(start + MAX_TEXT_LENGTH, limit);
                if (end < limit) {
                    const window = text.slice(start, end);
                    for (const pattern of [/[.!?…]["”’»)]*\s+/gu, /\n/g, /\s+/g]) {
                        let boundary = 0;
                        for (const match of window.matchAll(pattern)) boundary = match.index + match[0].length;
                        if (boundary >= MAX_TEXT_LENGTH / 2) {
                            end = start + boundary;
                            break;
                        }
                    }
                    if (/[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end])) end--;
                }
                const value = text.slice(start, end);
                if (value.trim()) chunks.push({start, end, text: value});
                start = end;
            }
        }
        while ((match = separators.exec(text)) !== null) {
            appendParagraph(match.index);
            start = match.index + match[0].length;
        }
        appendParagraph(text.length);
        return chunks;
    }

    // Ignore punctuation, casing and spacing differences in the model's audio
    // transcript. Do not require verbatim text (e.g. spoken numbers may expand).
    function comparableText(text) {
        return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
    }

    function checkTranscript(pending) {
        const expected = pending.expected;
        const spoken = comparableText(Array.from(pending.transcripts.values()).join(' '));
        if (!expected) return;
        // Exact repetition of the FULL input is unambiguously extra, even when
        // there are intentional repeated words or lines inside the source.
        if (spoken.startsWith(expected + expected) ||
            spoken.length > Math.max(expected.length * 2, expected.length + 24)) {
            throw new Error('Realtime narration repeated or exceeded the requested text');
        }
    }

    // Generous limit to allow dramatic delivery, but bound continuous audio
    // even if transcript events are missing or never advance.
    function audioLimitSeconds(text) {
        return Math.max(12, 10 + Array.from(text.trim()).length * 0.4);
    }

    async function createSecret(apiKey, model, signal) {
        const controller = new AbortController();
        const abort = () => controller.abort(signal.reason);
        signal.addEventListener('abort', abort, {once: true});
        const timer = setTimeout(() => controller.abort(new Error('Realtime client secret request timed out')), 15000);
        try {
            if (signal.aborted) abort();
            const body = {session: {type: 'realtime', model}};
            globalThis.logOpenAIRequest?.('POST', '/v1/realtime/client_secrets', body);
            const response = await fetch('https://api.openai.com/v1/realtime/client_secrets', {
                method: 'POST',
                headers: {Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json'},
                body: JSON.stringify(body),
                signal: controller.signal
            });
            if (!response.ok) throw new Error('Realtime client secret failed (HTTP ' + response.status + '): ' + (await response.text()).slice(0, 1000));
            const result = await response.json();
            if (!result.value) throw new Error('Realtime client secret missing');
            return result.value;
        } finally {
            clearTimeout(timer);
            signal.removeEventListener('abort', abort);
        }
    }

    class Connection {
        static async open(apiKey, model, voice, instructions, signal, narrationPrompt) {
            const prompt = narrationPrompt || await loadNarrationPrompt(signal);
            const secret = await createSecret(apiKey, model, signal);
            if (signal.aborted) throw signal.reason;
            const connection = new Connection(secret, model, voice, prompt, instructions, signal);
            await connection.ready;
            return connection;
        }

        constructor(secret, model, voice, prompt, instructions, signal) {
            this.signal = signal;
            this.closed = false;
            this.pending = null;
            this.ready = new Promise((resolve, reject) => {
                this.resolveReady = resolve;
                this.rejectReady = reject;
            });
            globalThis.logOpenAIRequest?.('WS CONNECT', '/v1/realtime', {model});
            this.socket = new WebSocket('wss://api.openai.com/v1/realtime?model=' + encodeURIComponent(model),
                ['realtime', 'openai-insecure-api-key.' + secret]);
            this.onAbort = () => this.close(signal.reason);
            signal.addEventListener('abort', this.onAbort, {once: true});
            this.socket.addEventListener('message', ({data}) => {
                if (this.closed) return;
                try {
                    const event = JSON.parse(data);
                    switch (event.type) {
                        case 'session.created':
                            this.resetTimeout();
                            this.send({
                                type: 'session.update',
                                session: {
                                    type: 'realtime',
                                    output_modalities: ['audio'],
                                    reasoning: {effort: 'minimal'},
                                    instructions: prompt + (instructions ? '\nVoice and delivery instructions (do not change the text): ' + instructions : ''),
                                    audio: {output: {voice, format: {type: 'audio/pcm', rate: SAMPLE_RATE}}}
                                }
                            });
                            break;
                        case 'session.updated':
                            clearTimeout(this.timer);
                            this.resolveReady();
                            break;
                        case 'response.created':
                            if (this.pending) this.pending.responseId = event.response?.id;
                            break;
                        case 'response.output_audio_transcript.delta':
                        case 'response.output_audio_transcript.done': {
                            const pending = this.pending;
                            if (!pending || (pending.responseId && event.response_id !== pending.responseId)) break;
                            const key = event.item_id + ':' + event.content_index;
                            if (event.type.endsWith('.done')) {
                                if (typeof event.transcript === 'string') pending.transcripts.set(key, event.transcript);
                            } else if (typeof event.delta === 'string') {
                                pending.transcripts.set(key, (pending.transcripts.get(key) || '') + event.delta);
                            }
                            checkTranscript(pending);
                            break;
                        }
                        case 'response.output_audio.delta': {
                            if (!this.pending || (this.pending.responseId && event.response_id !== this.pending.responseId)) break;
                            const bytes = Uint8Array.from(atob(event.delta), char => char.charCodeAt(0));
                            this.pending.bytes += bytes.length;
                            if (this.pending.bytes > this.pending.maxBytes) throw new Error('Realtime narration exceeded the audio duration limit');
                            this.resetTimeout();
                            this.pending.onAudio(bytes);
                            break;
                        }
                        case 'response.done': {
                            if (!this.pending || (this.pending.responseId && event.response?.id !== this.pending.responseId)) break;
                            if (event.response?.status !== 'completed') {
                                throw new Error('Realtime response did not complete: ' + JSON.stringify(event.response?.status_details || event.response?.status));
                            }
                            if (!this.pending.bytes || this.pending.bytes % 2 !== 0) throw new Error('No valid PCM audio was produced');
                            // The final response also carries transcripts, even if a delta was missed.
                            for (const item of event.response?.output || []) {
                                for (const [index, content] of (item.content || []).entries()) {
                                    if (typeof content.transcript === 'string') {
                                        this.pending.transcripts.set(item.id + ':' + index, content.transcript);
                                    }
                                }
                            }
                            checkTranscript(this.pending);
                            clearTimeout(this.timer);
                            clearTimeout(this.responseTimer);
                            const pending = this.pending;
                            this.pending = null;
                            pending.resolve();
                            break;
                        }
                        case 'error':
                            throw new Error('Realtime API error: ' + (event.error?.message || JSON.stringify(event.error)));
                    }
                } catch (error) {
                    this.close(error);
                }
            });
            this.socket.addEventListener('error', () => this.close(new Error('Realtime WebSocket connection failed')));
            this.socket.addEventListener('close', event => this.close(new Error('Realtime WebSocket closed (' + event.code + ')')));
            this.resetTimeout();
            if (signal.aborted) this.onAbort();
        }

        resetTimeout() {
            clearTimeout(this.timer);
            this.timer = setTimeout(() => this.close(new Error('Realtime speech timed out')), TIMEOUT_MS);
        }

        send(event) {
            globalThis.logOpenAIRequest?.('WS SEND', '/v1/realtime', event);
            this.socket.send(JSON.stringify(event));
        }

        async speak(text, onAudio) {
            await this.ready;
            if (this.closed) throw new Error('Realtime connection closed');
            if (this.pending) throw new Error('Realtime response already in progress');
            return new Promise((resolve, reject) => {
                const maxSeconds = audioLimitSeconds(text);
                this.pending = {resolve, reject, onAudio, bytes: 0, expected: comparableText(text),
                    transcripts: new Map(), responseId: null, maxBytes: maxSeconds * SAMPLE_RATE * 2};
                this.resetTimeout();
                // Unlike the idle timeout, this deadline cannot be extended by deltas.
                this.responseTimer = setTimeout(() => this.close(new Error('Realtime narration exceeded the response deadline')),
                    Math.max(60, maxSeconds * 2 + 30) * 1000);
                try {
                    this.send({
                        type: 'response.create',
                        response: {
                            conversation: 'none',
                            output_modalities: ['audio'],
                            input: [{type: 'message', role: 'user', content: [{type: 'input_text', text}]}]
                        }
                    });
                } catch (error) {
                    this.close(error);
                }
            });
        }

        close(error = new DOMException('Realtime speech cancelled', 'AbortError')) {
            if (this.closed) return;
            this.closed = true;
            clearTimeout(this.timer);
            clearTimeout(this.responseTimer);
            this.signal.removeEventListener('abort', this.onAbort);
            this.rejectReady(error);
            this.pending?.reject(error);
            this.pending = null;
            try { this.socket.close(); } catch { /* already closed */ }
        }
    }

    // One PCM player per text chunk. Schedule each received sample buffer on the
    // session's audio clock, not on independent timers or HTML audio elements.
    class PCMPlayer {
        constructor(context) {
            this.context = context;
            this.nodes = new Set();
            this.segments = [];
            this.samples = 0;
            this.nextTime = 0;
            this.complete = false;
            this.closed = false;
            this.remainder = null;
        }

        append(bytes) {
            if (this.closed) return;
            if (this.remainder !== null) {
                const joined = new Uint8Array(bytes.length + 1);
                joined[0] = this.remainder;
                joined.set(bytes, 1);
                bytes = joined;
            }
            this.remainder = bytes.length % 2 ? bytes[bytes.length - 1] : null;
            const count = Math.floor(bytes.length / 2);
            if (!count) return;
            const view = new DataView(bytes.buffer, bytes.byteOffset, count * 2);
            const buffer = this.context.createBuffer(1, count, SAMPLE_RATE);
            const samples = buffer.getChannelData(0);
            for (let i = 0; i < count; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
            const source = this.context.createBufferSource();
            source.buffer = buffer;
            source.connect(this.context.destination);
            // Give the first buffer (or an underrun) a small scheduling margin.
            const start = this.nextTime > this.context.currentTime
                ? this.nextTime : this.context.currentTime + 0.06;
            this.nextTime = start + buffer.duration;
            this.segments.push({start, end: this.nextTime, count, offset: this.samples});
            this.samples += count;
            this.nodes.add(source);
            source.onended = () => {
                this.nodes.delete(source);
                source.disconnect();
                if (this.complete && !this.nodes.size) this.resolveDrain?.();
            };
            source.start(start);
        }

        // Do not guess reading progress from partly generated audio.
        progress() {
            if (!this.complete || !this.samples) return 0;
            const now = this.context.currentTime;
            let played = 0;
            for (const segment of this.segments) {
                if (now < segment.start) break;
                played = segment.offset + Math.min(segment.count, (now - segment.start) * SAMPLE_RATE);
                if (now < segment.end) break;
            }
            return Math.min(1, played / this.samples);
        }

        drain() {
            if (this.remainder !== null) throw new Error('Incomplete PCM sample');
            this.complete = true;
            if (!this.nodes.size) return Promise.resolve();
            return new Promise(resolve => { this.resolveDrain = resolve; });
        }

        close() {
            this.closed = true;
            for (const node of this.nodes) {
                node.onended = null;
                try { node.stop(); } catch { /* already stopped */ }
                node.disconnect();
            }
            this.nodes.clear();
            this.resolveDrain?.();
        }
    }

    // The production player uses an actual HTMLMediaElement, so the browser
    // can route platform audio focus, media keys and headset controls to it.
    // Reuse the same element across paragraphs (including pause/resume).
    class MediaElementPlayer {
        constructor(audio, buffers, onPause, onPlay) {
            this.audio = audio;
            this.url = URL.createObjectURL(wavBlob(buffers));
            this.closed = false;
            this.finished = false;
            this.command = 0;
            this.done = new Promise((resolve, reject) => {
                this.resolve = resolve;
                this.reject = reject;
            });
            // An error may arrive before the playback loop starts waiting.
            this.done.catch(() => {});
            this.onEnded = () => {
                if (audio.ended) this.finish();
            };
            this.onError = () => {
                if (audio.error) this.finish(new Error('Audio element error ' + audio.error.code));
            };
            // Also handle the browser's default media controls if no action
            // handler was delivered. Ignore pending events from the old source.
            this.onPause = () => {
                if (!this.closed && !this.finished && audio.paused && !audio.ended && !audio.error) onPause();
            };
            this.onPlay = () => {
                if (!this.closed && !this.finished && !audio.paused) onPlay();
            };
            audio.addEventListener('ended', this.onEnded);
            audio.addEventListener('error', this.onError);
            audio.addEventListener('pause', this.onPause);
            audio.addEventListener('play', this.onPlay);
            audio.src = this.url;
        }

        finish(error) {
            if (this.finished) return;
            this.finished = true;
            if (error) this.reject(error);
            else this.resolve();
        }

        setPaused(paused) {
            if (this.closed || this.finished) return;
            const command = ++this.command;
            if (paused) {
                this.audio.pause();
            } else {
                // A pause or stop may interrupt a pending play() promise. Such
                // a stale rejection is not an error in the new playback state.
                const fail = error => {
                    if (!this.closed && command === this.command) this.finish(error);
                };
                try { Promise.resolve(this.audio.play()).catch(fail); }
                catch (error) { fail(error); }
            }
        }

        progress() {
            const duration = this.audio.duration;
            return Number.isFinite(duration) && duration > 0
                ? Math.max(0, Math.min(1, this.audio.currentTime / duration)) : 0;
        }

        close({keepSource = false} = {}) {
            if (this.closed) return;
            this.closed = true;
            const audio = this.audio;
            audio.removeEventListener('ended', this.onEnded);
            audio.removeEventListener('error', this.onError);
            audio.removeEventListener('pause', this.onPause);
            audio.removeEventListener('play', this.onPlay);
            audio.pause();
            if (!keepSource) {
                audio.removeAttribute('src');
                audio.load();
                URL.revokeObjectURL(this.url);
            }
            this.finish();
        }
    }

    function wavBlob(buffers) {
        const length = buffers.reduce((total, buffer) => total + buffer.byteLength, 0);
        const header = new ArrayBuffer(44);
        const view = new DataView(header);
        const ascii = (offset, text) => Array.from(text).forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)));
        ascii(0, 'RIFF');
        view.setUint32(4, length + 36, true);
        ascii(8, 'WAVEfmt ');
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true);
        view.setUint16(22, 1, true);
        view.setUint32(24, SAMPLE_RATE, true);
        view.setUint32(28, SAMPLE_RATE * 2, true);
        view.setUint16(32, 2, true);
        view.setUint16(34, 16, true);
        ascii(36, 'data');
        view.setUint32(40, length, true);
        return new Blob([header, ...buffers], {type: 'audio/wav'});
    }

    const api = {Connection, PCMPlayer, MediaElementPlayer, splitText, wavBlob, SAMPLE_RATE};
    if (typeof module === 'object' && module.exports) module.exports = api;
    else window.RealtimeSpeech = api;
})();

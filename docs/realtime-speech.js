// Shared Realtime text-to-speech transport and browser PCM playback.
// The account API key is used only for the HTTPS client-secret request.
// All WebSocket requests use the short-lived secret and contain text only.
(() => {
    const SAMPLE_RATE = 24000;
    const MIN_TEXT_LENGTH = 500;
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
        while (start < text.length) {
            const remaining = text.length - start;
            let end = text.length;
            if (remaining > MAX_TEXT_LENGTH) {
                // Leave at least 500 characters for the next chunk whenever
                // possible, rather than producing a tiny final fragment.
                const minimum = start + MIN_TEXT_LENGTH;
                const maximum = Math.min(start + MAX_TEXT_LENGTH, text.length - MIN_TEXT_LENGTH);
                end = maximum;
                const window = text.slice(start, maximum + 1);
                // Cut after a paragraph first, then a sentence, a word, or
                // finally a character. Preserve original text and offsets.
                for (const pattern of [/\r?\n(?:[ \t]*\r?\n)+/gu, /[.!?…]+["”’»)]*\s+/gu, /\s+/gu]) {
                    let boundary = 0;
                    for (const match of window.matchAll(pattern)) {
                        const candidate = start + match.index + match[0].length;
                        if (candidate >= minimum && candidate <= maximum) boundary = candidate;
                    }
                    if (boundary) {
                        end = boundary;
                        break;
                    }
                }
                // Do not divide a Unicode surrogate pair.
                if (/[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end])) {
                    end = end - 1 >= minimum ? end - 1 : end + 1 <= maximum ? end + 1 : end - 1;
                }
            }
            const value = text.slice(start, end);
            if (value.trim()) chunks.push({start, end, text: value});
            start = end;
        }
        return chunks;
    }

    // Audio transcripts may differ in casing, punctuation or spacing even
    // when the narration is correct. Compare the normalized lexical content.
    function comparableText(text) {
        return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
    }

    function narrationLog(message, warning = false) {
        if (typeof globalThis.logActivity === 'function') globalThis.logActivity(message);
        else if (warning) console.warn(message);
        else console.info(message);
    }

    function shortText(text) {
        return text.length <= 80 ? text : text.slice(0, 38) + '...' + text.slice(-39);
    }

    // Map normalized character spans back to the original, readable text.
    function excerpt(text, normalized, start, end) {
        if (start === end) return '';
        const offsets = [], ends = [];
        let mapped = '';
        for (const match of text.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
            const value = comparableText(match[0]);
            mapped += value;
            for (let i = 0; i < value.length; i++) {
                offsets.push(match.index);
                ends.push(match.index + match[0].length);
            }
        }
        return shortText(mapped === normalized ? text.slice(offsets[start], ends[end - 1]) : normalized.slice(start, end));
    }

    class NarrationStats {
        constructor(label, segments) {
            Object.assign(this, {label, segments, attempts: 0, completed: 0, retries: 0,
                differences: 0, repetitionDifferences: 0, repetitionAttempts: 0, rejected: 0, cancelled: 0});
            this.seen = new Set();
        }
        begin(segment) {
            this.attempts++;
            if (this.seen.has(segment)) this.retries++;
            this.seen.add(segment);
        }
        difference(segment, diff, firstRepetition) {
            this.differences++;
            if (diff.kind === 'suspected repetition') this.repetitionDifferences++;
            if (firstRepetition) this.repetitionAttempts++;
            narrationLog('Realtime transcript difference [' + this.label + ', segment ' + segment + ']: ' +
                JSON.stringify(diff), true);
        }
        logSummary(outcome) {
            const {label, segments, attempts, completed, retries, differences, repetitionDifferences, repetitionAttempts, rejected, cancelled} = this;
            narrationLog('Realtime narration statistics: ' + JSON.stringify({label, outcome, segments, attempts,
                completed, unsuccessfulAttempts: attempts - completed, retries, differences,
                suspectedRepetitionAttempts: repetitionAttempts, suspectedRepetitionDifferences: repetitionDifferences,
                validationRejections: rejected, responseCancels: cancelled}));
        }
    }

    class NarrationValidationError extends Error {
        constructor(message) {
            super(message);
            this.name = 'NarrationValidationError';
        }
    }

    // Incremental Levenshtein distance against any prefix of the expected
    // text, then the whole text on completion. Keep the bounded segment's DP
    // rows for tracing individual differences back to their sources.
    class TranscriptValidator {
        constructor(text, onDifference = () => {}) {
            this.source = text;
            this.expected = comparableText(text);
            this.onDifference = onDifference;
            this.logged = new Set();
            this.repetition = false;
            this.reset();
        }

        reset() {
            this.processed = '';
            this.row = Uint16Array.from({length: this.expected.length + 1}, (_, i) => i);
            this.rows = [this.row];
        }

        report(expectedStart, expectedEnd, spokenStart, spokenEnd, spoken, transcript, forceRepetition = false) {
            const inserted = spoken.slice(spokenStart, spokenEnd);
            const repetition = forceRepetition || (expectedStart === expectedEnd && inserted.length >= 8 &&
                spoken.slice(0, spokenStart).includes(inserted));
            const diff = {kind: repetition ? 'suspected repetition' : expectedStart === expectedEnd ? 'extra' :
                spokenStart === spokenEnd ? 'omitted' : 'changed', expectedOffset: expectedStart,
                spokenOffset: spokenStart, expected: excerpt(this.source, this.expected, expectedStart, expectedEnd),
                spoken: excerpt(transcript, comparableText(transcript), spokenStart, spokenEnd)};
            const key = JSON.stringify(diff);
            if (this.logged.has(key)) return;
            this.logged.add(key);
            const firstRepetition = repetition && !this.repetition;
            if (repetition) this.repetition = true;
            this.onDifference(diff, firstRepetition);
        }

        reportDifferences(spoken, transcript, prefixEnd) {
            // Trace one minimum-edit alignment; group adjacent edits. Only
            // report edits within the spoken prefix unless this is the final check.
            let i = spoken.length, j = prefixEnd, end = null;
            const spans = [];
            const flush = () => {
                if (end) spans.push([j, end.j, i, end.i]);
                end = null;
            };
            while (i || j) {
                if (i && j && spoken[i - 1] === this.expected[j - 1] &&
                    this.rows[i][j] === this.rows[i - 1][j - 1]) {
                    flush();
                    i--; j--;
                    continue;
                }
                if (!end) end = {i, j};
                if (i && j && this.rows[i][j] === this.rows[i - 1][j - 1] + 1) { i--; j--; }
                else if (i && this.rows[i][j] === this.rows[i - 1][j] + 1) i--;
                else j--;
            }
            flush();
            for (const span of spans.reverse()) this.report(...span, spoken, transcript);
        }

        check(transcript, final = false) {
            const normalized = comparableText(transcript);
            const expected = this.expected;
            // Do not permit a long tail after the intended text, even if the
            // model has repeated a legitimate phrase from elsewhere in it.
            const partialLimit = Math.min(24, Math.max(8, Math.ceil(normalized.length * 0.08)));
            const fullRepeat = expected.length > 0 && normalized.startsWith(expected + expected);
            const overlong = normalized.length > expected.length + partialLimit;
            if (fullRepeat) {
                this.report(expected.length, expected.length, expected.length, normalized.length, normalized, transcript, true);
            }
            // Bound the alignment work even if a single event contains excessive text.
            const spoken = normalized.slice(0, expected.length + partialLimit + 1);
            // Transcript.done can correct earlier delta text. Rebuild only
            // when the normalized prefix actually changed.
            if (!spoken.startsWith(this.processed)) this.reset();
            for (let i = this.processed.length; i < spoken.length; i++) {
                const next = new Uint16Array(this.row.length);
                next[0] = i + 1;
                for (let j = 1; j <= expected.length; j++) {
                    next[j] = Math.min(this.row[j] + 1, next[j - 1] + 1,
                        this.row[j - 1] + (spoken[i] === expected[j - 1] ? 0 : 1));
                }
                this.rows.push(next);
                this.row = next;
            }
            this.processed = spoken;
            let prefixEnd = expected.length;
            if (!final) {
                for (let j = 0; j <= expected.length; j++) {
                    if (this.row[j] < this.row[prefixEnd] || (this.row[j] === this.row[prefixEnd] &&
                        Math.abs(j - spoken.length) < Math.abs(prefixEnd - spoken.length))) prefixEnd = j;
                }
            }
            const distance = this.row[prefixEnd];
            if (distance && !fullRepeat) this.reportDifferences(spoken, transcript, prefixEnd);
            if (overlong || fullRepeat) {
                if (!fullRepeat && normalized.length > spoken.length)
                    this.report(expected.length, expected.length, spoken.length, normalized.length, normalized, transcript);
                throw new NarrationValidationError('Repeated or extra narration (' + normalized.length +
                    ' normalized characters; expected ' + expected.length + ')');
            }
            // The final comparison also catches omissions and premature stops.
            // Short text has no typo allowance; for long text tolerate small
            // transcript transcription differences, not substantial deviations.
            const limit = final ? Math.min(24, Math.floor(expected.length * 0.06)) : partialLimit;
            if ((final && expected && !spoken) || distance > limit) {
                throw new NarrationValidationError((final ? 'Final transcript differs from source' :
                    'Transcript deviates from source during generation') + ' (edit distance ' +
                    distance + ', allowed ' + limit + '; ' + spoken.length + '/' + expected.length +
                    ' normalized characters)');
            }
        }
    }

    function checkTranscript(pending, final = false) {
        const spoken = [...pending.transcripts.entries()]
            .sort(([a], [b]) => a.localeCompare(b, undefined, {numeric: true}))
            .map(([, text]) => text).join(' ');
        pending.validator.check(spoken, final);
    }

    // Generous limit to allow dramatic delivery, but bound continuous audio
    // even if transcript events are missing or never advance.
    function audioLimitSeconds(text) {
        return Math.max(12, 10 + Array.from(text.trim()).length * 0.25);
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
                            if (!pending.responseId && event.response_id) pending.responseId = event.response_id;
                            const key = (event.output_index ?? 0) + ':' + event.content_index;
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
                            if (!this.pending.responseId && event.response_id) this.pending.responseId = event.response_id;
                            const bytes = Uint8Array.from(atob(event.delta), char => char.charCodeAt(0));
                            this.pending.bytes += bytes.length;
                            if (this.pending.bytes > this.pending.maxBytes) throw new NarrationValidationError('Realtime narration exceeded the audio duration limit');
                            this.resetTimeout();
                            this.pending.onAudio(bytes);
                            break;
                        }
                        case 'response.done': {
                            if (!this.pending || (this.pending.responseId && event.response?.id !== this.pending.responseId)) break;
                            this.pending.responseDone = true;
                            if (event.response?.status !== 'completed') {
                                throw new Error('Realtime response did not complete: ' + JSON.stringify(event.response?.status_details || event.response?.status));
                            }
                            if (!this.pending.bytes || this.pending.bytes % 2 !== 0) throw new Error('No valid PCM audio was produced');
                            // The final response also carries transcripts, even if a delta was missed.
                            for (const [outputIndex, item] of (event.response?.output || []).entries()) {
                                for (const [index, content] of (item.content || []).entries()) {
                                    if (typeof content.transcript === 'string' && content.transcript) {
                                        this.pending.transcripts.set(outputIndex + ':' + index, content.transcript);
                                    }
                                }
                            }
                            checkTranscript(this.pending, true);
                            clearTimeout(this.timer);
                            clearTimeout(this.responseTimer);
                            const pending = this.pending;
                            this.pending = null;
                            if (pending.stats) pending.stats.completed++;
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

        async speak(text, onAudio, {stats, segment} = {}) {
            await this.ready;
            if (this.closed) throw new Error('Realtime connection closed');
            if (this.pending) throw new Error('Realtime response already in progress');
            return new Promise((resolve, reject) => {
                const maxSeconds = audioLimitSeconds(text);
                stats?.begin(segment);
                const validator = new TranscriptValidator(text, (diff, firstRepetition) => {
                    if (stats) stats.difference(segment, diff, firstRepetition);
                    else narrationLog('Realtime transcript difference: ' + JSON.stringify(diff), true);
                });
                this.pending = {resolve, reject, onAudio, bytes: 0, validator, stats,
                    transcripts: new Map(), responseId: null, responseDone: false, maxBytes: maxSeconds * SAMPLE_RATE * 2};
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
            const pending = this.pending;
            // conversation:none needs an explicit response ID; cancelling the
            // default conversation would not stop this out-of-band response.
            let cancelled = false;
            if (pending?.responseId && !pending.responseDone && this.socket.readyState === 1) {
                try {
                    this.send({type: 'response.cancel', response_id: pending.responseId});
                    cancelled = true;
                } catch { /* closing the transport still stops the response */ }
            }
            if (cancelled && pending?.stats) pending.stats.cancelled++;
            if (error instanceof NarrationValidationError) {
                if (pending?.stats) pending.stats.rejected++;
                const message = 'Realtime narration rejected: ' + error.message +
                    (cancelled ? ' (response.cancel sent)' : ' (response already finished or transport closed)') +
                    (pending?.responseId ? ' [' + pending.responseId + ']' : '');
                if (typeof globalThis.logActivity === 'function') globalThis.logActivity('⚠️ ' + message);
                else console.warn(message);
            }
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

    const api = {Connection, PCMPlayer, MediaElementPlayer, splitText, wavBlob, SAMPLE_RATE, TranscriptValidator, NarrationStats};
    if (typeof module === 'object' && module.exports) module.exports = api;
    else window.RealtimeSpeech = api;
})();

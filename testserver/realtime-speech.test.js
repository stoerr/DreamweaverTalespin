// Offline tests for server migration to the shared Realtime narration transport.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {Connection, splitText, SAMPLE_RATE, wavBlob, TranscriptValidator, NarrationStats} = require('../docs/realtime-speech');
const {textToSpeech, normalizeSpeechModel, normalizeSpeechVoice} = require('../storyserver/openai');

test('legacy server speech settings migrate to supported Realtime settings', () => {
    for (const model of ['tts-1', 'tts-1-hd', 'gpt-4o-mini-tts', 'browser-voice', undefined]) {
        assert.equal(normalizeSpeechModel(model), 'gpt-realtime-2.1-mini');
    }
    assert.equal(normalizeSpeechModel('gpt-realtime-2.1'), 'gpt-realtime-2.1');
    assert.equal(normalizeSpeechVoice('nova'), 'marin');
    assert.equal(normalizeSpeechVoice('alloy'), 'alloy');
});

test('server uses shared paragraph boundaries and native PCM format', async () => {
    const text = 'Line A\n\nLine B\n\nLine A';
    assert.deepEqual(splitText(text).map(part => part.text), [text]);
    assert.equal(SAMPLE_RATE, 24000);
    const wav = new DataView(await wavBlob([Uint8Array.of(1, 0)]).arrayBuffer());
    assert.equal(wav.getUint16(22, true), 1);
    assert.equal(wav.getUint32(24, true), 24000);
    assert.equal(wav.getUint16(34, true), 16);
});

test('failed Realtime segment is retried without retaining partial audio or repeating earlier parts', async t => {
    const oldKey = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = 'test-key-not-sent';
    t.after(() => {
        if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
        else process.env.OPENAI_API_KEY = oldKey;
    });
    let calls = [];
    let opened = 0;
    let closed = 0;
    t.mock.method(Connection, 'open', async (key, model, voice, instructions, signal, prompt) => {
        assert.equal(key, 'test-key-not-sent');
        assert.equal(model, 'gpt-realtime-2.1-mini');
        assert.equal(voice, 'marin');
        assert.match(prompt, /Repeat exactly what the user says/);
        opened++;
        return {
            closed: false,
            async speak(text, onAudio) {
                calls.push(text);
                if (calls.length === 2) {
                    onAudio(Uint8Array.of(99, 0));
                    throw new Error('Rejected partial response');
                }
                onAudio(Uint8Array.of(text.startsWith('B') ? 2 : 1, 0));
            },
            close() { this.closed = true; closed++; }
        };
    });
    const a = 'A sentence. '.repeat(50).trim();
    const b = 'B sentence. '.repeat(50).trim();
    const text = a + '\n\n' + b + '\n\n' + a;
    const chunks = splitText(text).map(chunk => chunk.text);
    assert.equal(chunks.length, 3);
    const output = await textToSpeech(text, {model: 'tts-1', voice: 'nova'});
    assert.deepEqual(calls, [chunks[0], chunks[1], chunks[1], chunks[2]]);
    assert.equal(opened, 2);
    assert.equal(closed, 2);
    assert.deepEqual(Buffer.concat(output), Buffer.from([1, 0, 2, 0, 1, 0]));
});

test('splitText balances segment sizes, preserves all content, and prefers paragraphs', () => {
    const paragraphs = ['A sentence. '.repeat(45).trim(), 'B sentence. '.repeat(46).trim(), 'C sentence. '.repeat(47).trim()];
    const text = paragraphs.join('\n\n');
    const parts = splitText(text);
    assert.equal(parts.length, 3);
    assert.equal(parts.map(part => part.text).join(''), text);
    assert.ok(parts.every(part => part.text.length >= 500 && part.text.length <= 1000));
    assert.ok(parts[0].text.endsWith('\n\n'));
    assert.ok(parts[1].text.endsWith('\n\n'));
    const long = 'Ein langer Satz mit Worten. '.repeat(54).trim();
    const balanced = splitText(long);
    assert.ok(balanced.every(part => part.text.length >= 500 && part.text.length <= 1000));
    assert.equal(balanced.map(part => part.text).join(''), long);
    const continued = splitText(long, 27);
    assert.equal(continued.map(part => part.text).join(''), long.slice(27));
    assert.equal(continued[0].start, 27);
    assert.deepEqual(splitText('Short story.').map(p => p.text), ['Short story.']);
});

test('streaming transcript validation accepts intentional repetitions and rejects added text or omissions', () => {
    const expected = 'A bell rang. A door opened. A bell rang. The traveler entered.';
    const valid = new TranscriptValidator(expected);
    valid.check('A bell rang.');
    valid.check('A bell rang, a door opened, a bell rang.');
    valid.check('A BELL RANG. A door opened. A bell rang. The traveler entered!', true);
    const long = 'The traveler walked slowly through the garden until the rain began to fall. ' +
        'He sought shelter under a large oak tree and waited for the sun.';
    const repeat = new TranscriptValidator(long);
    repeat.check('The traveler walked slowly through the garden');
    assert.throws(() => repeat.check('The traveler walked slowly through the garden ' +
        'The traveler walked slowly through the garden The traveler walked slowly through the garden'), /narration|deviates/);
    const omit = new TranscriptValidator(long);
    omit.check('The traveler walked slowly through the garden');
    assert.throws(() => omit.check('The traveler walked slowly through the garden', true), /Final transcript/);
    assert.throws(() => new TranscriptValidator(long).check('', true), /Final transcript/);
});

test('a divergent realtime response sends response.cancel with its ID before rejecting buffered audio', async t => {
    // Exercise the real transport without opening any network connection.
    const originalSocket = globalThis.WebSocket;
    const originalLog = globalThis.logActivity;
    const logs = [];
    globalThis.logActivity = message => logs.push(message);
    globalThis.WebSocket = class extends EventTarget {
        constructor() { super(); this.readyState = 1; this.sent = []; }
        send(data) { this.sent.push(JSON.parse(data)); }
        close() { this.readyState = 3; }
        emit(event) { this.dispatchEvent(new MessageEvent('message', {data: JSON.stringify(event)})); }
    };
    t.after(() => {
        globalThis.WebSocket = originalSocket;
        if (originalLog === undefined) delete globalThis.logActivity;
        else globalThis.logActivity = originalLog;
    });
    const connection = new Connection('unused', 'gpt-realtime-2.1-mini', 'marin', 'Read exactly', '', new AbortController().signal);
    const socket = connection.socket;
    t.after(() => connection.close());
    socket.emit({type: 'session.created'});
    socket.emit({type: 'session.updated'});
    await connection.ready;
    const expected = 'The traveler walked slowly through the garden until the rain began to fall. ' +
        'He sought shelter under a large oak tree and waited for the sun.';
    const stats = new NarrationStats('test chapter', 1);
    const result = connection.speak(expected, () => {}, {stats, segment: 1});
    const rejected = assert.rejects(result, /narration|deviates/);
    await Promise.resolve();
    const create = socket.sent.find(event => event.type === 'response.create');
    assert.equal(create.response.conversation, 'none');
    socket.emit({type: 'response.created', response: {id: 'resp_test'}});
    const delta = value => socket.emit({type: 'response.output_audio_transcript.delta', response_id: 'resp_test',
        item_id: 'item_test', content_index: 0, delta: value});
    delta('The traveler walked slowly through the garden ');
    assert.equal(connection.closed, false);
    delta('The traveler walked slowly through the garden The traveler walked slowly through the garden');
    await rejected;
    assert.deepEqual(socket.sent.find(event => event.type === 'response.cancel'),
        {type: 'response.cancel', response_id: 'resp_test'});
    assert.ok(logs.some(message => /response.cancel sent/.test(message)));
    assert.ok(logs.some(message => /Realtime transcript difference/.test(message)));
    stats.logSummary('failed');
    const summary = JSON.parse(logs.at(-1).split('Realtime narration statistics: ')[1]);
    assert.equal(summary.attempts, 1);
    assert.equal(summary.validationRejections, 1);
    assert.equal(summary.responseCancels, 1);
    assert.ok(summary.differences > 0);
    assert.equal(connection.closed, true);
});


test('differences are logged immediately, deduplicated and distinguish source repetitions', () => {
    const diffs = [];
    const validator = new TranscriptValidator('The cat sat on the mat.', (diff, repetition) => diffs.push({diff, repetition}));
    validator.check('The bat sat');
    assert.ok(diffs.some(({diff}) => diff.expected === 'c' && diff.spoken === 'b'));
    const count = diffs.length;
    validator.check('The bat sat');
    assert.equal(diffs.length, count);
    const repeated = new TranscriptValidator('A bell rings.', (diff, repetition) => diffs.push({diff, repetition}));
    assert.throws(() => repeated.check('A bell rings. A bell rings.'), /Repeated or extra narration/);
    assert.ok(diffs.some(({repetition}) => repetition));
    const intentional = new TranscriptValidator('A bell rings. A bell rings.', () => assert.fail('Unexpected difference'));
    intentional.check('A bell rings. A bell rings.', true);
});

// Offline tests for server migration to the shared Realtime narration transport.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {Connection, splitText, SAMPLE_RATE, wavBlob} = require('../docs/realtime-speech');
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
    assert.deepEqual(splitText(text).map(part => part.text), ['Line A', 'Line B', 'Line A']);
    assert.equal(SAMPLE_RATE, 24000);
    const wav = new DataView(await wavBlob([Uint8Array.of(1, 0)]).arrayBuffer());
    assert.equal(wav.getUint16(22, true), 1);
    assert.equal(wav.getUint32(24, true), 24000);
    assert.equal(wav.getUint16(34, true), 16);
});

test('failed Realtime paragraph is retried without retaining partial audio or repeating earlier parts', async t => {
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
        assert.match(prompt, /Read EXACTLY/);
        opened++;
        return {
            closed: false,
            async speak(text, onAudio) {
                calls.push(text);
                if (calls.length === 2) {
                    onAudio(Uint8Array.of(99, 0));
                    throw new Error('Rejected partial response');
                }
                onAudio(Uint8Array.of(text === 'B' ? 2 : 1, 0));
            },
            close() { this.closed = true; closed++; }
        };
    });
    const output = await textToSpeech('A\n\nB\n\nA', {model: 'tts-1', voice: 'nova'});
    assert.deepEqual(calls, ['A', 'B', 'B', 'A']);
    assert.equal(opened, 2);
    assert.equal(closed, 2);
    assert.deepEqual(Buffer.concat(output), Buffer.from([1, 0, 2, 0, 1, 0]));
});

import { cloneFishVoice, fishVoiceId, listFishVoices } from './src/fish.js';
import assert from 'node:assert/strict';
import { extractTaggedContent, parseContentTags, segmentText } from './src/segmenter.js';
import { __test as directorTest, applySoundEffects, directSegments, normalizeDirectorResult } from './src/director.js';
import { applyVoices, clearRuntimeSpeakerMap } from './src/voicebank.js';
import { activeTtsSettings, activeVoiceProfile, cloneDefaults, EMOTIONS, emotionOptionsForModel, mergeDefaultVoiceCatalog, normalizeTtsEmotion, SPEECH_28_SOUND_TAGS, VOICE_CATALOG_VERSION } from './src/constants.js';
import { buildElevenLabsUrl, buildTtsBody, buildTtsUrl, classifyTtsError, ElevenLabsAdapter, TtsService } from './src/tts.js';
import { buildCloneBody, buildCloneUrl, validateCloneFile, validateVoiceId } from './src/voiceclone.js';
import { joinApiUrl } from './src/utils.js';
import { readFile } from 'node:fs/promises';
import { audioBufferToMonoPcm16, buildBackgroundTrack, gapBetweenMs } from './src/background-audio.js';
import { AudioCache } from './src/cache.js';

const segmented = segmentText('夜色很静。*她抬起头。*「你好。」代码：```secret()``` ![图](x.png)');
assert.deepEqual(segmented.map(item => item.type), ['narration', 'dialogue', 'narration']);
assert.equal(segmented[0].text.includes('secret'), false);
assert.equal(segmented[0].text.includes('图'), false);
assert.deepEqual(segmented.map(item => item.idx), [0, 1, 2]);

const long = segmentText('甲。'.repeat(250));
assert.ok(long.every(item => item.text.length <= 400));

const tagged = extractTaggedContent('<thinking>秘密思考</thinking><content data-kind="正文">第一幕。</content><status>状态栏</status><正文>第二幕。</正文>', 'content, 正文');
assert.equal(tagged.text, '第一幕。\n第二幕。');
assert.deepEqual(tagged.matchedTags, ['content', '正文']);
assert.equal(extractTaggedContent('没有标签的消息', 'content').text, '');
assert.deepEqual(parseContentTags('<content>, article，正文'), ['content', 'article', '正文']);
assert.equal(extractTaggedContent('<story.part>安全正文</story.part>', 'story.part').text, '安全正文');

const directed = normalizeDirectorResult(segmented, [
    { idx: 0, type: 'narration', emotion: 'neutral', speed: 9, text: '模型篡改正文' },
    { idx: 1, type: 'dialogue', speaker: '楚弥', emotion: 'angry', speed: .8, pitch: 20, effects: [
        { tag: 'sighs', position: 'after', anchor: '你好' },
        { tag: 'crying', position: 'before', anchor: '你好' },
    ], text: '模型篡改台词' },
], { ttsModel: 'speech-2.8-hd' });
assert.equal(directed[0].text, segmented[0].text);
assert.equal(directed[0].emotion, 'calm');
assert.equal(directed[0].speed, 2);
assert.equal(directed[1].text, segmented[1].text);
assert.equal(directed[1].emotion, 'angry');
assert.equal(directed[1].pitch, 0);
assert.deepEqual(directed[1].effects, [{ tag: 'sighs', position: 'after', anchor: '你好' }]);
assert.equal(directed[1].ttsText, '你好(sighs)。');
assert.equal(directed[2].type, 'narration');
const fractionalPitch = normalizeDirectorResult([segmented[1]], [{ idx: 1, type: 'dialogue', speaker: '楚弥', pitch: -0.5 }], { ttsModel: 'speech-2.8-hd' });
assert.equal(fractionalPitch[0].pitch, 0);
const atmosphericDirection = normalizeDirectorResult(segmented, {
    scene: { mood: 'tense', tension: 3, pace: 'slow', arc: 'rising' },
    segments: [
        { idx: 0, type: 'narration', emotion: 'fearful', emotionConfidence: 'low', intensity: 1 },
        { idx: 1, type: 'dialogue', speaker: '楚弥', emotion: 'fearful', emotionConfidence: 'high', intensity: 3, pace: 'fast', pitchDirection: 'lower' },
    ],
}, { ttsModel: 'speech-2.8-hd' });
assert.equal(atmosphericDirection[0].sceneMood, 'tense');
assert.equal(atmosphericDirection[0].sceneTension, 3);
assert.equal(atmosphericDirection[0].sceneArc, 'rising');
assert.equal(atmosphericDirection[0].emotion, '');
assert.equal(atmosphericDirection[0].speed, 0.9);
assert.equal(atmosphericDirection[1].emotion, 'fearful');
assert.equal(atmosphericDirection[1].speed, 1.12);
assert.equal(atmosphericDirection[1].pitch, 0);
assert.equal(applySoundEffects('他说：“好。”', [{ tag: 'chuckle', position: 'before', anchor: '好' }]), '他说：“(chuckle)好。”');
const oldModelDirected = normalizeDirectorResult(segmented, [{ idx: 1, effects: [{ tag: 'laughs', position: 'after', anchor: '你好' }] }], { ttsModel: 'speech-02-hd' });
assert.deepEqual(oldModelDirected[1].effects, []);
assert.equal(oldModelDirected[1].ttsText, segmented[1].text);

const duplicateDirectorOutput = '[{"idx":0,"type":"narration","speaker":"阿[甲]"}]\n[{"idx":0,"type":"dialogue","speaker":"错误副本"}]';
assert.equal(directorTest.extractJsonArray(duplicateDirectorOutput)[0].speaker, '阿[甲]');
assert.equal(directorTest.extractJsonArray('说明：[不是 JSON]\n```json\n[{"idx":0}]\n```')[0].idx, 0);
assert.equal(directorTest.extractDirectorPayload('说明：```json\n{"scene":{"mood":"tender"},"segments":[{"idx":0}]}\n```').scene.mood, 'tender');
assert.throws(() => directorTest.extractJsonArray('没有数组'), /没有返回 JSON 数组/);
assert.equal(SPEECH_28_SOUND_TAGS.length, 19);
assert.match(directorTest.directorPrompt([], 'speech-2.8-hd'), /laughs, chuckle/);
assert.match(directorTest.directorPrompt([], 'speech-2.8-hd'), /没有 crying 标签/);
assert.match(directorTest.directorPrompt([], 'speech-02-hd'), /所有 effects 必须为 \[\]/);
assert.match(directorTest.directorPrompt([], 'speech-2.8-hd'), /只分析本次输入的当前一条消息/);
assert.match(directorTest.directorPrompt([], 'speech-2.8-hd'), /整场气氛/);

const originalFetch = globalThis.fetch;
let directorCalls = 0;
try {
    globalThis.fetch = async (_url, options) => {
        directorCalls++;
        const request = JSON.parse(options.body);
        const input = JSON.parse(request.messages[1].content);
        assert.equal(input.scope, 'current_message_only');
        assert.equal(input.segments[0].type, 'narration');
        if (directorCalls === 2) assert.match(request.messages[0].content, /严格格式模式/);
        const content = directorCalls === 1 ? '格式错误' : '{"scene":{"mood":"mysterious","tension":1,"pace":"slow","arc":"steady"},"segments":[{"idx":0,"type":"narration","speaker":null,"emotion":"calm","emotionConfidence":"medium","intensity":1,"pace":"slow","pitchDirection":"natural","effects":[]}]}';
        return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        });
    };
    const retriedDirector = await directSegments([{ idx: 0, type: 'narration', text: '夜色。' }], {
        apiKey: 'test-key',
        baseUrl: 'https://example.com',
        model: 'flash-test',
        temperature: 0,
    });
    assert.equal(directorCalls, 2);
    assert.equal(retriedDirector[0].type, 'narration');
} finally {
    globalThis.fetch = originalFetch;
}

const settings = cloneDefaults();
const dualSettings = cloneDefaults();
dualSettings.elevenLabsVoices.voiceBank.push({ voiceId: 'eleven-voice', label: '如鸽', toneTag: 'warm' });
dualSettings.elevenLabsVoices.fallbackVoiceId = 'eleven-voice';
dualSettings.elevenLabsVoices.fuzzyPools.unknown = ['eleven-voice'];
dualSettings.tts.elevenlabs.apiKey = 'eleven-test-key';
assert.equal(activeVoiceProfile(dualSettings).voiceBank.length, settings.voiceBank.length);
dualSettings.tts.provider = 'elevenlabs';
assert.equal(activeTtsSettings(dualSettings).model, 'eleven_v4');
assert.equal(activeTtsSettings(dualSettings).apiKey, 'eleven-test-key');
assert.equal(activeVoiceProfile(dualSettings).voiceBank.length, 1);
clearRuntimeSpeakerMap();
assert.equal(applyVoices([{ type: 'dialogue', speaker: '楚弥', voiceOverride: 'female-shaonv' }], dualSettings, 'card')[0].voiceId, 'eleven-voice');
dualSettings.elevenLabsVoices.bindings.card = { main: { speaker: '楚弥', voiceId: 'eleven-voice' }, extras: [], narrator: '' };
assert.equal(applyVoices([{ type: 'dialogue', speaker: '楚弥' }], dualSettings, 'card')[0].voiceId, 'eleven-voice');
const elevenPrompt = directorTest.directorPrompt(['楚弥'], 'eleven_v4', 'elevenlabs');
assert.match(elevenPrompt, /方括号表演标签/);
assert.match(elevenPrompt, /deliveryTag/);
assert.doesNotMatch(elevenPrompt, /Speech 2.8 拟声标签/);
const elevenDirected = normalizeDirectorResult([{ idx: 0, type: 'dialogue', text: '你好。' }], [{
    idx: 0, speaker: '楚弥', type: 'dialogue', emotion: 'sad', deliveryTag: 'whispers',
    effects: [{ tag: 'sighs', position: 'before', anchor: '你好' }, { tag: 'gunshot', position: 'after', anchor: '你好' }],
}], { ttsModel: 'eleven_v4', provider: 'elevenlabs' });
assert.equal(elevenDirected[0].ttsText, '[sighs]你好。');
assert.equal(elevenDirected[0].deliveryTag, 'whispers');
const elevenBody = buildTtsBody(elevenDirected[0], activeTtsSettings(dualSettings));
assert.equal(elevenBody.text, '[whispers] [sighs]你好。');
assert.equal(elevenBody.model_id, 'eleven_v4');
assert.deepEqual(Object.keys(elevenBody.voice_settings).sort(), ['similarity_boost', 'stability']);
assert.equal(elevenBody.voice_setting, undefined);
assert.equal(elevenBody.emotion, undefined);
assert.equal(buildTtsBody(elevenDirected[0], { ...activeTtsSettings(dualSettings), model: 'eleven_multilingual_v2' }).text, '你好。');
// A delivery change must land at its original-text anchor and survive the TTS safety check.
const turningLine = '逗你的。放心，我会陪你。';
const turningDirection = normalizeDirectorResult([{ idx: 0, type: 'dialogue', text: turningLine }], [{
    idx: 0, type: 'dialogue', speaker: '楚弥', deliveryTag: 'mischievously',
    effects: [{ tag: 'reassuring', position: 'before', anchor: '放心' }],
    text: '模型擅自改写的台词',
}], { provider: 'elevenlabs', ttsModel: 'eleven_v4' })[0];
assert.equal(turningDirection.text, turningLine);
for (const model of ['eleven_v4', 'eleven_v4_turbo', 'eleven_v3']) {
    assert.equal(buildTtsBody(turningDirection, { ...activeTtsSettings(dualSettings), model }).text,
        '[mischievously] 逗你的。[reassuring]放心，我会陪你。');
}
for (const model of ['eleven_multilingual_v2', 'eleven_flash_v2_5']) {
    assert.equal(buildTtsBody(turningDirection, { ...activeTtsSettings(dualSettings), model }).text, turningLine);
}
const thoughtfulDirection = normalizeDirectorResult([{ idx: 0, type: 'dialogue', text: '我想想。也许可以。' }], [{
    idx: 0, type: 'dialogue', deliveryTag: 'thoughtful', effects: [
        { tag: 'short pause', position: 'before', anchor: '也许' },
        { tag: 'gunshot', position: 'before', anchor: '也许' },
        { tag: 'shouts', position: 'before', anchor: '不存在的锚点' },
    ],
}], { provider: 'elevenlabs', ttsModel: 'eleven_v4' })[0];
assert.equal(buildTtsBody(thoughtfulDirection, activeTtsSettings(dualSettings)).text,
    '[thoughtful] 我想想。[short pause]也许可以。');
assert.equal(buildTtsBody({ ...turningDirection, ttsText: '被篡改的正文' }, activeTtsSettings(dualSettings)).text,
    `[mischievously] ${turningLine}`);
assert.equal(buildElevenLabsUrl(activeTtsSettings(dualSettings), 'eleven-voice'), 'https://api.elevenlabs.io/v1/text-to-speech/eleven-voice?output_format=mp3_44100_128');
try {
    globalThis.fetch = async (url, options) => {
        assert.match(url, /eleven-voice/);
        assert.equal(options.headers['xi-api-key'], 'eleven-test-key');
        assert.equal(JSON.parse(options.body).text, '你好。');
        return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
    };
    const audio = await new ElevenLabsAdapter(activeTtsSettings(dualSettings)).synthesize({ text: '你好。', voiceId: 'eleven-voice' });
    assert.equal(audio.type, 'audio/mpeg');
    assert.equal(audio.size, 3);
    const memory = new Map();
    const cache = { get: async key => memory.get(key), put: async (key, blob) => memory.set(key, blob) };
    const elevenService = new TtsService(activeTtsSettings(dualSettings), cache, { retryDelays: [] });
    const elevenKey = await elevenService.keyFor({ text: '你好。', voiceId: 'eleven-voice' });
    assert.notEqual(elevenKey, await new TtsService(dualSettings.tts, cache, { retryDelays: [] }).keyFor({ text: '你好。', voiceId: 'eleven-voice' }));
    assert.notEqual(elevenKey, await new TtsService({ ...activeTtsSettings(dualSettings), stability: 0.9 }, cache).keyFor({ text: '你好。', voiceId: 'eleven-voice' }));
    globalThis.fetch = async () => new Response(JSON.stringify({ detail: { message: 'quota_exceeded' } }), {
        status: 429, headers: { 'Content-Type': 'application/json' },
    });
    await assert.rejects(new ElevenLabsAdapter(activeTtsSettings(dualSettings)).synthesize({ text: '你好。', voiceId: 'eleven-voice' }), error => error.kind === 'quota' && !error.retryable);
} finally {
    globalThis.fetch = originalFetch;
}
assert.equal(settings.tts.model, 'speech-2.8-hd');
assert.equal(settings.voiceCatalogVersion, VOICE_CATALOG_VERSION);
assert.ok(settings.voiceBank.length >= 30);
assert.ok(settings.voiceBank.some(voice => voice.voiceId === 'Chinese (Mandarin)_Gentle_Youth'));
assert.ok(settings.fuzzyPools.male_young.includes('Chinese (Mandarin)_Gentle_Youth'));
const migratedCatalog = mergeDefaultVoiceCatalog({
    voiceBank: [{ voiceId: 'custom-voice', label: '自定义音色' }],
    fuzzyPools: { male_young: ['custom-voice'] },
});
assert.equal(migratedCatalog.voiceBank.filter(voice => voice.voiceId === 'custom-voice').length, 1);
assert.ok(migratedCatalog.voiceBank.some(voice => voice.voiceId === 'Chinese (Mandarin)_Warm_Girl'));
assert.ok(migratedCatalog.fuzzyPools.male_young.includes('custom-voice'));
assert.ok(migratedCatalog.fuzzyPools.male_young.includes('Chinese (Mandarin)_Gentle_Youth'));
assert.equal(settings.miniPlayerVisible, true);
assert.equal(settings.backgroundPlayback, false);
clearRuntimeSpeakerMap();
const voices1 = applyVoices([{ type: 'dialogue', speaker: '沈砚', gender: 'male', ageTag: 'young' }], settings, 'card.png');
clearRuntimeSpeakerMap();
const voices2 = applyVoices([{ type: 'dialogue', speaker: '沈砚', gender: 'male', ageTag: 'young' }], settings, 'card.png');
assert.equal(voices1[0].voiceId, voices2[0].voiceId);
const overridden = applyVoices([{ type: 'dialogue', speaker: '沈砚', voiceOverride: 'custom-voice' }], settings, 'card.png');
assert.equal(overridden[0].voiceId, 'custom-voice');
const toneSettings = cloneDefaults();
toneSettings.voiceBank = [
    { voiceId: 'warm-voice', toneTag: 'warm' },
    { voiceId: 'cold-voice', toneTag: 'cold' },
];
toneSettings.fuzzyPools = { male_young: ['warm-voice', 'cold-voice'], unknown: [] };
clearRuntimeSpeakerMap();
assert.equal(applyVoices([{ type: 'dialogue', speaker: '季川', gender: 'male', ageTag: 'young', toneTag: 'warm' }], toneSettings, 'tone-card')[0].voiceId, 'warm-voice');
clearRuntimeSpeakerMap();
const elderVoice = applyVoices([{ type: 'dialogue', speaker: '周爷爷', gender: 'male', ageTag: 'elder', toneTag: 'warm' }], settings, 'elder-card')[0].voiceId;
assert.ok(settings.fuzzyPools.male_elder.includes(elderVoice));

assert.equal(joinApiUrl('https://example.com/v1', '/v1/models'), 'https://example.com/v1/models');
assert.equal(buildTtsUrl({ baseUrl: 'https://api.minimaxi.com', groupId: '' }), 'https://api.minimaxi.com/v1/t2a_v2');
assert.equal(buildTtsUrl({ baseUrl: 'https://old.example', groupId: '123' }), 'https://old.example/v1/t2a_v2?GroupId=123');
const ttsBody = buildTtsBody({ text: '你好', voiceId: 'v1', speed: 1, emotion: 'calm' }, { model: 'speech-02-hd', globalSpeed: 1 });
assert.equal(ttsBody.audio_setting.format, 'mp3');
assert.equal(ttsBody.audio_setting.sample_rate, 32000);
assert.equal(ttsBody.voice_setting.emotion, 'calm');
const tts28Body = buildTtsBody({ text: '你好', ttsText: '你好(laughs)', voiceId: 'v1', speed: 1.1, pitch: 2, emotion: 'happy' }, { model: 'speech-2.8-hd', globalSpeed: 1 });
assert.equal(tts28Body.text, '你好(laughs)');
assert.equal(tts28Body.voice_setting.pitch, 0);
const restoredTts28Body = buildTtsBody({ text: '你好。', effects: [{ tag: 'laughs', position: 'before', anchor: '你好' }], voiceId: 'v1', speed: 1, emotion: 'happy' }, { model: 'speech-2.8-hd', globalSpeed: 1 });
assert.equal(restoredTts28Body.text, '(laughs)你好。');
const oldTtsBody = buildTtsBody({ text: '你好', ttsText: '你好(laughs)', voiceId: 'v1', speed: 1, emotion: 'happy' }, { model: 'speech-02-hd', globalSpeed: 1 });
assert.equal(oldTtsBody.text, '你好');
const tamperedTtsBody = buildTtsBody({ text: '你好', ttsText: '被改写了(laughs)', voiceId: 'v1', speed: 1, emotion: 'happy' }, { model: 'speech-2.8-hd', globalSpeed: 1 });
assert.equal(tamperedTtsBody.text, '你好');
const invalidParamsBody = buildTtsBody({ text: '你好', voiceId: 'v1', speed: 1, pitch: -0.5, emotion: '' }, { model: 'speech-2.8-hd', globalSpeed: 1 });
assert.equal(invalidParamsBody.voice_setting.pitch, 0);
assert.equal(Number.isInteger(invalidParamsBody.voice_setting.pitch), true);
assert.equal('emotion' in invalidParamsBody.voice_setting, false);
const legacyWhisperBody = buildTtsBody({ text: '你好', voiceId: 'v1', speed: 1, emotion: 'whipser' }, { model: 'speech-2.6-hd', globalSpeed: 1 });
assert.equal(legacyWhisperBody.voice_setting.emotion, 'whisper');
const unsupportedWhisperBody = buildTtsBody({ text: '你好', voiceId: 'v1', speed: 1, emotion: 'whisper' }, { model: 'speech-2.8-hd', globalSpeed: 1 });
assert.equal('emotion' in unsupportedWhisperBody.voice_setting, false);
assert.equal(buildTtsBody({ text: '你好', voiceId: 'v1', speed: 1, emotion: 'fluent' }, { model: 'speech-2.8-hd', globalSpeed: 1 }).voice_setting.emotion, 'fluent');
assert.ok(EMOTIONS.includes('whisper'));
assert.equal(EMOTIONS.includes('whipser'), false);
assert.equal(normalizeTtsEmotion('neutral', 'speech-2.8-hd'), 'calm');
assert.deepEqual(emotionOptionsForModel('speech-2.8-hd').slice(-1), ['fluent']);
assert.deepEqual(emotionOptionsForModel('speech-2.6-hd').slice(-2), ['fluent', 'whisper']);
assert.doesNotMatch(directorTest.directorPrompt([], 'speech-2.8-hd'), /"pitchDirection"/);
assert.match(directorTest.directorPrompt([], 'speech-2.8-hd'), /音高由梨园固定/);
assert.doesNotMatch(directorTest.directorPrompt([], 'speech-2.8-hd'), /whisper/);
assert.match(directorTest.directorPrompt([], 'speech-2.6-hd'), /whisper/);
assert.equal(classifyTtsError({ httpStatus: 429, message: 'too many requests' }).kind, 'rate_limit');
assert.equal(classifyTtsError({ httpStatus: 429 }).retryable, true);
assert.equal(classifyTtsError({ httpStatus: 503 }).kind, 'server');
assert.equal(classifyTtsError({ httpStatus: 401 }).retryable, false);
assert.equal(classifyTtsError({ statusCode: 2049 }).kind, 'auth');
assert.equal(classifyTtsError({ statusCode: 2056 }).kind, 'quota');
assert.equal(classifyTtsError({ statusCode: 20132 }).kind, 'voice');

const retryService = new TtsService({ concurrency: 4, model: 'speech-02-hd' }, null, { retryDelays: [0, 0, 0] });
let retryCalls = 0;
retryService.adapter.synthesize = async () => {
    retryCalls++;
    if (retryCalls < 4) throw Object.assign(new Error('请求过于频繁'), { kind: 'rate_limit', retryable: true, label: '请求过于频繁', statusCode: 1002 });
    return new Blob(['ok'], { type: 'audio/mpeg' });
};
const retryResult = await retryService.synthesizeSegment({ text: '重试', voiceId: 'v1', speed: 1, emotion: 'calm' });
assert.equal(retryCalls, 4);
assert.equal(retryResult.attempts, 4);
assert.equal(retryService.effectiveConcurrency, 1);
assert.equal(Boolean(retryResult.blob), true);

const nonRetryService = new TtsService({ concurrency: 3, model: 'speech-02-hd' }, null, { retryDelays: [0, 0, 0] });
let nonRetryCalls = 0;
nonRetryService.adapter.synthesize = async () => {
    nonRetryCalls++;
    throw Object.assign(new Error('密钥错误'), { kind: 'auth', retryable: false, label: '密钥无效', statusCode: 2049 });
};
const nonRetryResult = await nonRetryService.synthesizeSegment({ text: '不重试', voiceId: 'v1', speed: 1, emotion: 'calm' });
assert.equal(nonRetryCalls, 1);
assert.equal(nonRetryResult.errorKind, 'auth');

const cacheRecords = [
    { key: 'old', size: 4, createdAt: 1, lastUsed: 30 },
    { key: 'recent', size: 6, createdAt: 90, lastUsed: 20 },
    { key: 'legacy', size: 3, lastUsed: 5 },
];
const cacheDeletes = [];
const maintenanceCache = new AudioCache();
maintenanceCache.list = async () => cacheRecords;
maintenanceCache.transaction = async (_mode, callback) => callback({ delete: key => { cacheDeletes.push(key); return {}; } });
maintenanceCache.usage = async () => ({ bytes: cacheRecords.filter(record => !cacheDeletes.includes(record.key)).reduce((sum, record) => sum + record.size, 0), count: cacheRecords.length - cacheDeletes.length });
const ageResult = await maintenanceCache.pruneByAge(1, 24 * 60 * 60 * 1000 + 50);
assert.deepEqual(cacheDeletes, ['old', 'legacy']);
assert.equal(ageResult.freedBytes, 7);
cacheDeletes.length = 0;
const sizeResult = await maintenanceCache.pruneToSize(7 / 1024 / 1024);
assert.deepEqual(cacheDeletes, ['legacy', 'recent']);
assert.equal(sizeResult.remainingBytes, 4);

assert.equal(validateVoiceId('PlayHouse01'), 'PlayHouse01');
assert.throws(() => validateVoiceId('1bad'), /Voice ID/);
assert.throws(() => validateVoiceId('too_sh-'), /Voice ID/);
assert.equal(validateCloneFile({ name: 'sample.m4a', size: 1024 }, 12).name, 'sample.m4a');
assert.throws(() => validateCloneFile({ name: 'sample.aac', size: 1024 }, 12), /mp3/);
assert.throws(() => validateCloneFile({ name: 'sample.wav', size: 1024 }, 4), /10 秒/);
const cloneBody = buildCloneBody('12345678901234567890', { voiceId: 'PlayHouse01', noiseReduction: true, volumeNormalization: false });
assert.match(cloneBody, /"file_id":12345678901234567890/);
assert.equal(JSON.parse(cloneBody).voice_id, 'PlayHouse01');
assert.equal(buildCloneUrl({ baseUrl: 'https://api.minimaxi.com', groupId: '' }, '/v1/files/upload'), 'https://api.minimaxi.com/v1/files/upload');
assert.equal(buildCloneUrl({ baseUrl: 'https://old.example/v1', groupId: '42' }, '/v1/voice_clone'), 'https://old.example/v1/voice_clone?GroupId=42');

const fakeAudioBuffer = values => ({
    sampleRate: 1000,
    numberOfChannels: 1,
    length: values.length,
    getChannelData: () => Float32Array.from(values),
});
const pcm = audioBufferToMonoPcm16(fakeAudioBuffer([-1, -.5, 0, .5, 1]));
assert.deepEqual([...pcm], [-32768, -16384, 0, 16384, 32767]);
assert.equal(gapBetweenMs({ type: 'narration', speaker: '' }, { type: 'dialogue', speaker: '甲' }, { afterNarration: 300, speakerSwitch: 250 }), 550);
assert.equal(gapBetweenMs({ type: 'dialogue', speaker: '甲' }, { type: 'dialogue', speaker: '甲' }, { afterDialogue: 0, speakerSwitch: 250 }), 0);
const backgroundItems = [
    { type: 'narration', speaker: '', blob: new Blob(['n']) },
    { type: 'dialogue', speaker: '甲', blob: new Blob(['d']) },
];
const backgroundTrack = await buildBackgroundTrack(backgroundItems, {
    gaps: { afterNarration: 300, afterDialogue: 200, speakerSwitch: 250 },
    decode: async () => fakeAudioBuffer(Array(100).fill(.25)),
});
assert.equal(backgroundTrack.cues.length, 2);
assert.equal(backgroundTrack.cues[1].start, .65);
assert.equal(backgroundTrack.duration, .75);
assert.equal(backgroundTrack.blob.size, 1544);
assert.equal(new TextDecoder().decode((await backgroundTrack.blob.arrayBuffer()).slice(0, 4)), 'RIFF');
const dialogueBackground = await buildBackgroundTrack(backgroundItems, {
    mode: 'dialogue',
    decode: async () => fakeAudioBuffer(Array(100).fill(.25)),
});
assert.deepEqual(dialogueBackground.cues.map(cue => cue.index), [1]);

const [indexSource, panelSource, styleSource] = await Promise.all([
    readFile(new URL('./index.js', import.meta.url), 'utf8'),
    readFile(new URL('./panel.html', import.meta.url), 'utf8'),
    readFile(new URL('./style.css', import.meta.url), 'utf8'),
]);
assert.match(indexSource, /!settings\.miniPlayerVisible/);
assert.match(indexSource, /\['ph_reread', 'ph_bar_restart'\]/);
assert.match(indexSource, /ph_bar_hide.+hideMiniPlayer/);
assert.match(indexSource, /prepareBackgroundForCurrent/);
assert.match(indexSource, /function restoreReadingQueue\(\)/);
assert.match(indexSource, /async function synthesizeAndPlayPreview\(segment\)/);
assert.match(indexSource, /if \(page === 'read'\) restoreReadingQueue\(\)/);
assert.match(indexSource, /readingQueueSnapshot \|\|= \{ cursor: player\.cursor, mode: player\.mode \}/);
assert.doesNotMatch(indexSource, /currentSegments = \[(?:result|sample)\]/);
assert.match(indexSource, /buildTtsBody\(item, ttsSettings\(\)\)/);
assert.match(indexSource, /safe\.tts\.elevenlabs\.apiKey = ''/);
assert.match(indexSource, /ttsProvider: tts\.provider/);
assert.match(panelSource, /ph_tts_provider/);
assert.match(panelSource, /ph_import_eleven_voices/);
assert.match(indexSource, /data-cue-emotion/);
assert.match(indexSource, /data-cue-speed/);
assert.match(indexSource, /stored\.manualParameters/);
assert.match(indexSource, /ph-voice-section/);
assert.match(indexSource, /male_elder: '男 · 老年'/);
assert.match(indexSource, /female_elder: '女 · 老年'/);
assert.match(panelSource, /id="ph_mini_player"/);
assert.match(panelSource, /value="elder">老年/);
assert.match(panelSource, /id="ph_background_playback"/);
assert.match(panelSource, /id="ph_cache_cleanup_mode"/);
assert.match(panelSource, /id="ph_cache_keep_days"/);
assert.match(panelSource, /id="ph_cache_cleanup_mb"/);
assert.match(indexSource, /segments: segments\.map\(segmentForMetadata\)/);
assert.match(indexSource, /for \(const key of \['ttsText', 'blob'/);
assert.match(panelSource, /id="ph_bar_restart"[^>]+本层从头播放/);
assert.match(panelSource, /id="ph_bar_hide"[^>]+隐藏迷你播放条/);
assert.match(styleSource, /--ph-control-bg: #262320/);
assert.match(styleSource, /--ph-control-fg: #f1ece8/);
assert.match(styleSource, /background-color: var\(--ph-control-bg\) !important/);
assert.match(styleSource, /-webkit-text-fill-color: var\(--ph-control-fg\)/);
assert.match(styleSource, /input:-webkit-autofill/);


// Adjacent quoted turns must remain assignable to different speakers.
assert.deepEqual(segmentText('“在吗？”“在。”').map(item => item.text), ['在吗？', '在。']);
assert.equal(segmentText('快走！！快走！', { maxChars: 4 }).map(item => item.text).join(''), '快走！！快走！');
assert.match(panelSource, /id="ph_fish_key" type="password"/);
assert.match(indexSource, /safe\.tts\.fish\.apiKey = ''/);
const fishSettings = cloneDefaults();
fishSettings.tts.provider = 'fish';
Object.assign(fishSettings.tts.fish, { apiKey: 'fish-test', model: 's3-pro', baseUrl: 'https://invalid.example', concurrency: 8 });
const fishConfig = activeTtsSettings(fishSettings);
assert.equal(fishConfig.model, 's3-pro-free');
assert.equal(fishConfig.concurrency, 5);
assert.equal(fishConfig.baseUrl, 'https://api.fish.audio');
assert.equal(activeVoiceProfile(fishSettings), fishSettings.fishVoices);
assert.equal(applyVoices([{ type: 'dialogue', voiceOverride: 'alien' }], fishSettings)[0].voiceId, 'default');
assert.equal(fishVoiceId('https://fish.audio/m/0123456789abcdef0123456789abcdef/?x=1'), '0123456789abcdef0123456789abcdef');
assert.equal(fishVoiceId('https://example.org/m/no'), '');
const fishPrompt = directorTest.directorPrompt([], fishConfig.model, 'fish');
assert.match(fishPrompt, /wrap/);
assert.doesNotMatch(fishPrompt, /ElevenLabs|MiniMax/);
const fishSegment = { idx: 0, type: 'dialogue', text: '过来。只告诉你。' };
const fishDirection = {
    idx: 0, type: 'dialogue', speaker: '素弦', deliveryTag: 'playful',
    effects: [
        { tag: 'invalid', position: 'before', anchor: '过来' },
        { tag: 'whisper', position: 'wrap', anchor: '只告诉你' },
        { tag: 'emphasis', position: 'wrap', anchor: '告诉' },
        { tag: 'laughs', position: 'after', anchor: '。' },
    ],
};
const fishOptions = { provider: 'fish', ttsModel: fishConfig.model };
const fishLine = normalizeDirectorResult([fishSegment], [fishDirection], fishOptions)[0];
assert.equal(fishLine.effects.length, 1);
assert.equal(fishLine.ttsText, '[playful] 过来。<whisper>只告诉你</whisper>。');
assert.equal(buildTtsBody({ ...fishLine, ttsText: '篡改', deliveryTag: 'gently' }, fishConfig).text, '[gently] 过来。<whisper>只告诉你</whisper>。');
for (const override of [{ type: 'narration' }, { emotionConfidence: 'low' }]) {
    const [plain] = normalizeDirectorResult([fishSegment], [{ ...fishDirection, ...override }], fishOptions);
    assert.equal(plain.ttsText, fishSegment.text);
    assert.equal(plain.deliveryTag, '');
}
const previousFetch = globalThis.fetch;
try {
    const json = (data, status = 200) => Response.json(data, { status });
    let calls = 0;
    globalThis.fetch = async (url, options) => {
        calls++;
        assert.equal(url, 'https://api.fish.audio/v1/tts');
        assert.equal(options.headers.model, 's3-pro-free');
        assert.equal(options.headers.Authorization, 'Bearer fish-test');
        assert.deepEqual(JSON.parse(options.body), { text: fishLine.ttsText, format: 'mp3', prosody: { speed: 1 } });
        if (calls === 1) return json({ message: 'concurrency_exceeded' }, 429);
        return new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'audio/mpeg' } });
    };
    const store = new Map();
    const fishService = new TtsService(fishConfig, { get: key => store.get(key), put: (key, blob) => store.set(key, blob) }, { retryDelays: [0] });
    const audio = await fishService.synthesizeSegment(fishLine);
    assert.equal(audio.attempts, 2);
    assert.equal(audio.blob.type, 'audio/mpeg');
    assert.equal(fishService.effectiveConcurrency, 2);
    assert.equal((await fishService.synthesizeSegment(fishLine)).cached, true);
    assert.equal(calls, 2);
    assert.notEqual(audio.audioKey, await fishService.keyFor({ ...fishLine, voiceId: 'id-2' }));
    assert.notEqual(audio.audioKey, await fishService.keyFor({ ...fishLine, deliveryTag: '' }));
    assert.equal(buildTtsBody({ ...fishLine, voiceId: 'id-2' }, fishConfig).reference_id, 'id-2');
    const invalid = await new TtsService({ ...fishConfig, model: 's3-pro' }, null).synthesizeSegment(fishLine);
    assert.match(invalid.error, /仅允许/);
    assert.equal(calls, 2);
    globalThis.fetch = async () => json({ message: 'no credit' }, 402);
    const rejected = await fishService.synthesizeSegment(fishLine, { force: true });
    assert.equal(rejected.errorKind, 'quota');
    assert.equal(rejected.attempts, 1);
    let blockedCalls = 0;
    globalThis.fetch = async () => { blockedCalls++; return json({ message: 'invalid key' }, 401); };
    const blocked = new TtsService({ ...fishConfig, concurrency: 1 }, null);
    const failures = await blocked.synthesizeAll([fishLine, fishLine, fishLine]);
    assert.equal(blockedCalls, 1);
    assert(failures.every(line => line.errorKind === 'auth'));
    const ready = { type: 'tts', _id: 'voice-1', title: '声线', state: 'trained' };
    globalThis.fetch = async url => {
        assert.match(url, /self=true/);
        return json({ items: [ready, { ...ready, state: 'failed', _id: 'bad' }], has_more: url.endsWith('=1') });
    };
    assert.deepEqual((await listFishVoices('test')).map(v => v.voiceId), ['voice-1']);
    globalThis.fetch = async (url, options) => {
        if (options.method === 'POST') {
            assert.equal(url, 'https://api.fish.audio/model');
            assert.equal(options.body.get('visibility'), 'private');
            assert.equal(options.body.get('train_mode'), 'fast');
            assert.equal(options.body.get('voices').name, 'voice.wav');
            return json({ ...ready, state: 'training' });
        }
        assert.equal(url, 'https://api.fish.audio/model/voice-1');
        return json(ready);
    };
    const sample = new File(['mock'], 'voice.wav');
    assert.deepEqual(await cloneFishVoice('test', sample, '声线', { interval: 0 }), { voiceId: 'voice-1' });
    globalThis.fetch = async () => json({ ...ready, state: 'failed' });
    await assert.rejects(cloneFishVoice('test', sample, '声线', {}), /训练失败/);
    calls = 0;
    globalThis.fetch = async () => {
        calls++;
        const segments = calls === 1 ? [] : [fishDirection];
        return json({ choices: [{ message: { content: JSON.stringify({ segments }) } }] });
    };
    const [fixed] = await directSegments([fishSegment], { apiKey: 'key', baseUrl: 'https://example.org', model: 'test' }, [], fishOptions);
    assert.equal(calls, 2);
    assert.equal(fixed.speaker, '素弦');
} finally {
    globalThis.fetch = previousFetch;
}
console.log('梨园纯模块测试通过');

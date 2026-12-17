import { FISH_API, FISH_MODEL } from './constants.js';
import { clamp } from './utils.js';

export const FISH_DELIVERY = Object.freeze([
    'warmly', 'gently', 'reassuring', 'curious', 'hesitant', 'thoughtful', 'playful',
    'excited', 'surprised', 'sad', 'angry', 'nervous', 'calm', 'annoyed', 'whispering',
    'holding back tears', 'holding back anger', 'laughing nervously', 'shouting',
]);
export const FISH_REACTIONS = Object.freeze(['chuckles', 'laughs', 'sighs', 'gasps', 'exhales', 'clears throat']);
export const FISH_SCOPED = Object.freeze(['whisper', 'emphasis', 'soft', 'fast', 'slow', 'stress', 'forceful']);

// Only place approved cues on unique, non-overlapping parts of the local text.
export function fishPerformance(source, deliveryTag, effects) {
    const delivery = FISH_DELIVERY.includes(deliveryTag) ? deliveryTag : '';
    const spans = [];
    for (const effect of Array.isArray(effects) ? effects : []) {
        if (spans.length === 2) break;
        const { tag, anchor, position } = effect ?? {};
        if (typeof anchor !== 'string' || !anchor.trim()) continue;
        const start = source.indexOf(anchor);
        if (start < 0 || start !== source.lastIndexOf(anchor)) continue;
        const end = start + anchor.length;
        const wrap = position === 'wrap' && FISH_SCOPED.includes(tag);
        const point = position === 'before' ? start : end;
        if (!wrap) {
            if (!['before', 'after'].includes(position)) continue;
            if (FISH_DELIVERY.includes(tag)) {
                if ((point === 0 && delivery) || !/[\p{L}\p{N}]/u.test(source.slice(point))) continue;
            } else if (!FISH_REACTIONS.includes(tag)) continue;
        }
        const from = wrap ? start : point;
        const to = wrap ? end : point;
        if (spans.some(s => s.from === from || (s.from < to && s.to > from))) continue;
        spans.push({ from, to, cue: { tag, position, anchor },
            value: wrap ? `<${tag}>${anchor}</${tag}>` : `[${tag}]` });
    }
    let text = source;
    for (const { from, to, value } of spans.sort((a, b) => b.from - a.from)) {
        text = text.slice(0, from) + value + text.slice(to);
    }
    return { deliveryTag: delivery, effects: spans.map(s => s.cue), ttsText: delivery ? `[${delivery}] ${text}` : text };
}

export function buildFishBody(segment, settings) {
    const { ttsText } = fishPerformance(String(segment.text ?? ''), segment.deliveryTag, segment.effects);
    const speed = clamp(Number(segment.speed || 1) * Number(settings.globalSpeed || 1), 0.5, 2, 1);
    const body = { text: ttsText, format: 'mp3', prosody: { speed } };
    if (segment.voiceId && segment.voiceId !== 'default') body.reference_id = segment.voiceId;
    return body;
}

function authorization(key) {
    if (!key?.trim()) throw new Error('请先填写鱼声 API Key');
    return { Authorization: `Bearer ${key.trim()}` };
}

async function fishError(response) {
    const data = await response.json().catch(() => null);
    const message = data?.message || data?.detail?.message || data?.detail || data?.error?.message;
    return typeof message === 'string' ? message : `HTTP ${response.status}`;
}

export async function fishSpeech(segment, settings, signal) {
    if (settings.model !== FISH_MODEL) throw new Error('鱼声仅允许使用 s3-pro-free，请重新选择语音服务');
    const response = await fetch(`${FISH_API}/v1/tts`, {
        method: 'POST', redirect: 'error', signal,
        headers: { ...authorization(settings.apiKey), 'Content-Type': 'application/json', model: FISH_MODEL },
        body: JSON.stringify(buildFishBody(segment, settings)),
    });
    if (!response.ok || /json|text\//i.test(response.headers.get('content-type'))) {
        throw Object.assign(new Error(await fishError(response)), { httpStatus: response.status });
    }
    const blob = await response.blob();
    if (!blob.size) throw new Error('鱼声没有返回有效音频');
    return blob.slice(0, blob.size, 'audio/mpeg');
}

async function fishModel(key, path, signal, body) {
    const response = await fetch(`${FISH_API}/model${path}`, {
        method: body ? 'POST' : 'GET', redirect: 'error', headers: authorization(key), signal, body,
    });
    if (!response.ok) throw new Error(`鱼声音色服务 · ${await fishError(response)}`);
    return response.json();
}

export function fishVoiceId(input) {
    const value = String(input ?? '').trim();
    if (/^[\w-]+$/.test(value)) return value;
    const match = value.match(/^https:\/\/(?:[\w-]+\.)?fish\.audio\/(?:[\w-]+\/)*([a-f\d]{32})(?:[/?#]|$)/i);
    return match?.[1] || '';
}

export async function listFishVoices(key, signal) {
    const voices = new Map();
    for (let page = 1; ; page++) {
        const data = await fishModel(key, `?self=true&page_size=100&page_number=${page}`, signal);
        if (!Array.isArray(data.items)) throw new Error('鱼声音色列表格式异常');
        const previous = voices.size;
        for (const item of data.items) {
            const voiceId = fishVoiceId(item?._id);
            if (!voiceId || item.type !== 'tts' || item.state !== 'trained') continue;
            voices.set(voiceId, { voiceId, label: item.title || voiceId, gender: 'unknown',
                ageTag: 'unknown', toneTag: 'unknown', note: '鱼声账号音色' });
        }
        if (!data.items.length || !(data.has_more ?? (page * 100 < data.total))) break;
        if (page >= 100 || (previous && previous === voices.size && voices.has(data.items[0]._id))) break;
    }
    return [...voices.values()];
}

export async function cloneFishVoice(key, file, title, { signal, onProgress, interval = 3000 }) {
    if (!title) throw new Error('请填写音色显示名');
    const body = new FormData();
    for (const [name, value] of Object.entries({ visibility: 'private', type: 'tts', train_mode: 'fast',
        title, generate_sample: 'false', enhance_audio_quality: 'true' })) body.append(name, value);
    body.append('voices', file, file.name);
    onProgress?.('正在向鱼声上传录音，创建私有音色…');
    let model = await fishModel(key, '', signal, body);
    const voiceId = fishVoiceId(model._id);
    if (!voiceId) throw new Error('鱼声未返回音色 ID，请到账号检查创建结果');
    const deadline = Date.now() + 300000;
    while (model.state !== 'trained') {
        if (model.state === 'failed') throw new Error(`鱼声音色 ${voiceId} 训练失败，请检查录音`);
        if (Date.now() >= deadline) throw new Error(`音色仍在处理中，请稍后从鱼声获取我的音色 · ${voiceId}`);
        onProgress?.('音色已提交，正在等待鱼声处理…');
        await new Promise(resolve => setTimeout(resolve, interval));
        signal?.throwIfAborted();
        model = await fishModel(key, '/' + voiceId, signal);
    }
    return { voiceId };
}

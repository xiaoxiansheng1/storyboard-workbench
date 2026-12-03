import crypto from 'node:crypto';
import { extFromMime, sniffExt } from '../assets.mjs';
import { timeoutSignal } from './signal.mjs';
import { errorText } from '../utils/message.mjs';

export const VOLC_DEFAULT_ENDPOINT =
  'https://openspeech.bytedance.com/api/v3/tts/unidirectional';

export const VOLC_GET_VOICE_ENDPOINT =
  'https://openspeech.bytedance.com/api/v3/tts/get_voice';

export const VOLC_VOICE_STATUS = {
  0: '未找到',
  1: '训练中',
  2: '训练成功',
  3: '训练失败',
  4: '已激活',
};

export const VOLC_VOICE_LANGUAGES = {
  0: '中文',
  1: '英文',
  2: '日语',
  3: '西班牙语',
  4: '印尼语',
  5: '葡萄牙语',
  6: '德语',
  7: '法语',
  8: '韩语',
  9: '意大利语',
  10: '泰语',
  11: '越南语',
  12: '俄语',
  13: '菲律宾语',
  14: '马来语',
  15: '阿拉伯语',
  16: '墨西哥西班牙语',
  17: '巴西葡萄牙语',
  19: '波兰语',
  20: '土耳其语',
  21: '瑞典语',
};

export const VOLC_RESOURCE_IDS = ['seed-tts-2.0', 'seed-icl-2.0'];

export const VOLC_FORMATS = ['mp3', 'ogg_opus'];

export const VOLC_SAMPLE_RATES = [8000, 16000, 22050, 24000, 32000, 44100, 48000];

export const VOLC_BIT_RATES = [64000, 160000];

export const VOLC_RANGES = {
  speechRate: [-50, 100],
  loudnessRate: [-50, 100],
  pitch: [-12, 12],
  concurrency: [1, 8],
};

const FORMAT_MIME = {
  mp3: 'audio/mpeg',
  ogg_opus: 'audio/ogg',
};

const FORMAT_EXT = {
  mp3: 'mp3',
  ogg_opus: 'ogg',
};

const DEFAULT_TEST_TEXT = '你好，这是一条豆包语音合成测试。';

function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(num)));
}

function normalizeChoice(value, list, fallback) {
  return list.includes(value) ? value : fallback;
}

function normalizeNumericChoice(value, list, fallback) {
  const num = Number(value);
  return list.includes(num) ? num : fallback;
}

function badRequest(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function resolveOptions(base = {}, override = {}, node = null) {
  const endpoint = String(override.endpoint ?? base.endpoint ?? VOLC_DEFAULT_ENDPOINT)
    .trim()
    .replace(/\/+$/, '') || VOLC_DEFAULT_ENDPOINT;
  const apiKey = String(override.apiKey || base.apiKey || '').trim();
  const resourceId = normalizeChoice(
    String(override.resourceId ?? base.resourceId ?? 'seed-tts-2.0').trim(),
    VOLC_RESOURCE_IDS,
    'seed-tts-2.0',
  );
  const nodeSpeaker = typeof node?.data?.speaker === 'string' ? node.data.speaker.trim() : '';
  const globalSpeaker = String(override.speaker ?? base.speaker ?? '').trim();
  const speaker = nodeSpeaker || globalSpeaker;
  const model = String(override.model ?? base.model ?? '').trim();
  const format = normalizeChoice(
    String(override.format ?? base.format ?? 'mp3').trim().toLowerCase(),
    VOLC_FORMATS,
    'mp3',
  );
  const rawSampleRate = normalizeNumericChoice(
    override.sampleRate ?? base.sampleRate,
    VOLC_SAMPLE_RATES,
    24000,
  );
  // 官方文档规定：ogg_opus 仅支持 48000 Hz
  const sampleRate = format === 'ogg_opus' ? 48000 : rawSampleRate;
  const bitRate = normalizeNumericChoice(
    override.bitRate ?? base.bitRate,
    VOLC_BIT_RATES,
    160000,
  );
  const speechRate = clampInt(
    override.speechRate ?? base.speechRate,
    VOLC_RANGES.speechRate[0],
    VOLC_RANGES.speechRate[1],
    0,
  );
  const loudnessRate = clampInt(
    override.loudnessRate ?? base.loudnessRate,
    VOLC_RANGES.loudnessRate[0],
    VOLC_RANGES.loudnessRate[1],
    0,
  );
  const pitch = clampInt(
    override.pitch ?? base.pitch,
    VOLC_RANGES.pitch[0],
    VOLC_RANGES.pitch[1],
    0,
  );
  const nodeContext =
    typeof node?.data?.contextText === 'string' ? node.data.contextText.trim() : '';
  const globalContext = String(override.contextText ?? base.contextText ?? '').trim();
  const contextText = nodeContext || globalContext;
  const timeoutMs = Math.max(15000, Number(override.timeoutMs ?? base.timeoutMs) || 120000);

  return {
    endpoint,
    apiKey,
    resourceId,
    speaker,
    model,
    format,
    sampleRate,
    bitRate,
    speechRate,
    loudnessRate,
    pitch,
    contextText,
    timeoutMs,
  };
}

export function buildGetVoiceRequest({ apiKey, speakerId, customSpeakerId = '' }) {
  const cleanCustom = String(customSpeakerId || '').trim();
  const cleanSpeaker = String(speakerId || '').trim();
  const body = cleanCustom
    ? {
        speaker_id: 'custom_speaker_id',
        custom_speaker_id: cleanCustom,
      }
    : {
        speaker_id: cleanSpeaker,
      };
  return {
    headers: {
      'Content-Type': 'application/json',
      'X-Api-Key': String(apiKey || '').trim(),
      'X-Api-Request-Id': crypto.randomUUID(),
    },
    body,
  };
}

export function buildVolcengineRequest(text, options) {
  const reqParams = {
    text,
    speaker: options.speaker,
    audio_params: {
      format: options.format,
      sample_rate: options.sampleRate,
      bit_rate: options.bitRate,
      speech_rate: options.speechRate,
      loudness_rate: options.loudnessRate,
      enable_subtitle: false,
    },
  };

  // 官方文档：仅当 speaker 为复刻音色时需指定 model，且指定后不支持 context_texts
  if (options.resourceId === 'seed-icl-2.0' && options.model) {
    reqParams.model = options.model;
  }

  const additions = {};
  if (options.pitch !== 0) {
    additions.post_process = { pitch: options.pitch };
  }
  if (options.resourceId === 'seed-tts-2.0' && options.contextText) {
    additions.context_texts = [options.contextText];
  }
  if (Object.keys(additions).length) {
    reqParams.additions = JSON.stringify(additions);
  }

  return {
    headers: {
      'Content-Type': 'application/json',
      'X-Api-Key': options.apiKey,
      'X-Api-Resource-Id': options.resourceId,
      'X-Api-Request-Id': crypto.randomUUID(),
      'X-Control-Require-Usage-Tokens-Return': '*',
    },
    body: { req_params: reqParams },
  };
}

async function readChunkedStream(res, logid) {
  if (!res.body) {
    throw new Error(`豆包语音接口没有返回数据流${logid ? ` (logid: ${logid})` : ''}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  const chunks = [];
  let buffer = '';
  let textWords = null;
  let finished = false;

  const parseLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line) return false;

    let payload;
    try {
      payload = JSON.parse(line);
    } catch {
      throw new Error(
        `豆包语音返回格式异常：${line.slice(0, 200)}${logid ? ` (logid: ${logid})` : ''}`,
      );
    }

    if (Number.isFinite(Number(payload?.usage?.text_words))) {
      textWords = Number(payload.usage.text_words);
    }

    const code = Number(payload?.code ?? 0);
    if (code === 0) {
      if (typeof payload?.data === 'string' && payload.data.length > 0) {
        chunks.push(Buffer.from(payload.data, 'base64'));
      }
      return false;
    }

    if (code === 20000000) {
      finished = true;
      return true;
    }

    const detail = payload?.message || errorText(payload, line);
    throw new Error(`豆包语音合成失败 [${code}]：${detail}${logid ? ` (logid: ${logid})` : ''}`);
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newlineIndex = buffer.indexOf('\n');
      while (newlineIndex >= 0) {
        const line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        if (parseLine(line)) {
          await reader.cancel().catch(() => {});
          return { data: Buffer.concat(chunks), textWords, finished };
        }
        newlineIndex = buffer.indexOf('\n');
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      parseLine(buffer);
    }
  } finally {
    reader.releaseLock?.();
  }

  return { data: Buffer.concat(chunks), textWords, finished };
}

export function createVolcengineTTSProvider(config) {
  const volcConfig = () => config.audio?.volcengine || {};

  function validateReady({ node } = {}) {
    const opts = resolveOptions(volcConfig(), {}, node);
    if (!opts.apiKey) {
      throw badRequest('未配置豆包语音 API Key，请先在「系统设置 → 语音合成」里填写');
    }
    if (!opts.speaker) {
      throw badRequest('未配置豆包音色 ID，请先在「系统设置 → 语音合成」或节点中填写');
    }
  }

  function signatureFor({ node }) {
    const opts = resolveOptions(volcConfig(), {}, node);
    const effectiveModel = opts.resourceId === 'seed-icl-2.0' ? opts.model : '';
    const effectiveContext = opts.resourceId === 'seed-tts-2.0' ? opts.contextText : '';
    return [
      node.data.textHash,
      'volcengine',
      opts.resourceId,
      opts.speaker,
      opts.format,
      opts.sampleRate,
      opts.bitRate,
      opts.speechRate,
      opts.loudnessRate,
      opts.pitch,
      effectiveContext,
      effectiveModel,
    ].join('|');
  }

  async function synthesize({ text, node, override = {}, signal }) {
    const cleanText = String(text || '').trim();
    if (!cleanText) throw badRequest('文本为空，无法合成语音');

    const opts = resolveOptions(volcConfig(), override, node);
    if (!opts.apiKey) {
      throw badRequest('未配置豆包语音 API Key，请先在「系统设置 → 语音合成」里填写');
    }
    if (!opts.speaker) {
      throw badRequest('未配置豆包音色 ID，请先在「系统设置 → 语音合成」或节点中填写');
    }

    const { headers, body } = buildVolcengineRequest(cleanText, opts);
    const res = await fetch(opts.endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: timeoutSignal(opts.timeoutMs, signal),
    });

    const logid = res.headers?.get?.('x-tt-logid') || '';
    if (!res.ok) {
      const raw = await res.text();
      let parsed = null;
      try {
        parsed = raw ? JSON.parse(raw) : null;
      } catch {
        parsed = null;
      }
      const detail = errorText(parsed, raw) || `HTTP ${res.status}`;
      throw new Error(`豆包语音请求失败 HTTP ${res.status}：${detail}${logid ? ` (logid: ${logid})` : ''}`);
    }

    const { data, textWords } = await readChunkedStream(res, logid);
    if (!data.length) {
      throw new Error(`豆包语音接口未返回音频数据${logid ? ` (logid: ${logid})` : ''}`);
    }

    const mime = FORMAT_MIME[opts.format] || 'audio/mpeg';
    const ext = FORMAT_EXT[opts.format] || extFromMime(mime, '') || sniffExt(data);
    return {
      data,
      mime,
      ext,
      meta: {
        resourceId: opts.resourceId,
        speaker: opts.speaker,
        textWords,
        logid,
      },
    };
  }

  async function generate({ text, node, signal }) {
    return synthesize({ text, node, signal });
  }

  async function test(override = {}, signal) {
    const sampleText = String(override.text || DEFAULT_TEST_TEXT).trim().slice(0, 50) || DEFAULT_TEST_TEXT;
    try {
      const result = await synthesize({
        text: sampleText,
        override: { ...override, timeoutMs: 30000 },
        signal,
      });
      return {
        ok: true,
        provider: 'volcengine',
        resourceId: result.meta.resourceId,
        speaker: result.meta.speaker,
        mime: result.mime,
        bytes: result.data.length,
        textWords: result.meta.textWords,
        logid: result.meta.logid,
        audioDataUrl: `data:${result.mime};base64,${result.data.toString('base64')}`,
      };
    } catch (error) {
      const code = error?.cause?.code || error?.code;
      const message =
        error?.name === 'TimeoutError'
          ? '请求超时'
          : code === 'ENOTFOUND' || code === 'EAI_AGAIN'
            ? '无法解析火山引擎接口地址，请检查网络'
            : error?.message || String(error);
      return { ok: false, provider: 'volcengine', error: message };
    }
  }

  async function getVoice({ speakerId, customSpeakerId = '', apiKey = '' } = {}, signal) {
    const cfg = volcConfig();
    const key = String(apiKey || cfg.apiKey || '').trim();
    if (!key) {
      throw badRequest('未配置豆包语音 API Key，请先在「系统设置 → 语音合成」里填写');
    }
    const cleanCustom = String(customSpeakerId || '').trim();
    const cleanSpeaker = String(speakerId || '').trim();
    if (!cleanCustom && !cleanSpeaker) {
      throw badRequest('请填写要查询的音色 ID（speaker_id）');
    }

    const endpoint =
      String(cfg.getVoiceEndpoint || VOLC_GET_VOICE_ENDPOINT)
        .trim()
        .replace(/\/+$/, '') || VOLC_GET_VOICE_ENDPOINT;
    const { headers, body } = buildGetVoiceRequest({
      apiKey: key,
      speakerId: cleanSpeaker,
      customSpeakerId: cleanCustom,
    });

    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: timeoutSignal(20000, signal),
    });

    const logid = res.headers?.get?.('x-tt-logid') || '';
    const raw = await res.text();
    let parsed = null;
    try {
      parsed = raw ? JSON.parse(raw) : null;
    } catch {
      parsed = null;
    }

    if (!res.ok) {
      const detail = errorText(parsed, raw) || `HTTP ${res.status}`;
      throw new Error(
        `音色查询失败 HTTP ${res.status}：${detail}${logid ? ` (logid: ${logid})` : ''}`,
      );
    }
    if (!parsed || typeof parsed !== 'object') {
      throw new Error(
        `音色查询返回格式异常：${raw.slice(0, 200)}${logid ? ` (logid: ${logid})` : ''}`,
      );
    }

    const code = parsed.code !== undefined ? Number(parsed.code) : 0;
    if (Number.isFinite(code) && code !== 0 && code !== 20000000) {
      const detail = parsed.message || errorText(parsed, raw) || '未知错误';
      throw new Error(`音色查询失败 [${code}]：${detail}${logid ? ` (logid: ${logid})` : ''}`);
    }

    const status = Number.isFinite(Number(parsed.status)) ? Number(parsed.status) : 0;
    const language = Number.isFinite(Number(parsed.language)) ? Number(parsed.language) : null;
    const speakerStatus = Array.isArray(parsed.speaker_status) ? parsed.speaker_status : [];
    const primaryStatus =
      speakerStatus.find((item) => Number(item?.model_type) === 5) ||
      speakerStatus.find((item) => typeof item?.demo_audio === 'string' && item.demo_audio) ||
      speakerStatus[0] ||
      null;
    const modelTypeRaw = primaryStatus?.model_type ?? parsed.model_type;
    const modelType = Number.isFinite(Number(modelTypeRaw)) ? Number(modelTypeRaw) : null;
    const demoAudio =
      (typeof primaryStatus?.demo_audio === 'string' && primaryStatus.demo_audio.trim()) ||
      (typeof parsed.demo_audio === 'string' && parsed.demo_audio.trim()) ||
      '';

    return {
      ok: true,
      speakerId: cleanCustom || String(parsed.speaker_id || cleanSpeaker).trim(),
      customSpeakerId: cleanCustom,
      status,
      statusLabel: VOLC_VOICE_STATUS[status] || `状态 ${status}`,
      ready: status === 2 || status === 4,
      language,
      languageLabel: language !== null ? VOLC_VOICE_LANGUAGES[language] || '' : '',
      availableTrainingTimes: Number.isFinite(Number(parsed.available_training_times))
        ? Number(parsed.available_training_times)
        : null,
      createTime: Number.isFinite(Number(parsed.create_time)) ? Number(parsed.create_time) : null,
      modelType,
      demoAudio,
      speakerStatus,
      logid,
    };
  }

  return {
    name: 'volcengine',
    get model() {
      return volcConfig().resourceId || 'seed-tts-2.0';
    },
    requiresVoice: false,
    validateReady,
    signatureFor,
    generate,
    test,
    getVoice,
  };
}

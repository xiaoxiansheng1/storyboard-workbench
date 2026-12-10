import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.mjs';
import { ProjectManager, ID_PATTERN } from './projects.mjs';
import { parseCsv } from './utils/csv.mjs';
import { buildProject } from './import.mjs';
import { createProvider } from './providers/index.mjs';
import {
  AUDIO_PROVIDERS,
  AUDIO_PROVIDER_LABELS,
  createAudioProvider,
} from './providers/audio.mjs';
import {
  VOLC_BIT_RATES,
  VOLC_FORMATS,
  VOLC_RANGES,
  VOLC_RESOURCE_IDS,
  VOLC_SAMPLE_RATES,
} from './providers/volcengine-tts.mjs';
import { AICLONE_MODELS } from './providers/aiclone.mjs';
import {
  Settings,
  SETTING_LIMITS,
  AUDIO_INFER_MODES,
  IMAGE_SIZES,
  DEFAULT_IMAGE_SIZE,
  normalizeVolcVoices,
} from './settings.mjs';
import { hashPrompt } from './hash.mjs';
import { roundTo } from './utils/num.mjs';
import { extFromMime, pruneAssets, saveAsset, sniffExt } from './assets.mjs';
import { Usage } from './usage.mjs';
import { audioPeaks, extractPoster, probeVideo, probeAudio } from './video.mjs';
import { VoiceStore } from './voice.mjs';
import {
  audioLane,
  audioPosition,
  audioTailEdges,
  createAudioNode,
  firstFreeAudioPosition,
  hashAudio,
  nextAudioNo,
  orderedAudioNodes,
  renumberAudio,
  splitAudioText,
} from './audio.mjs';

// data/ 被两个服务进程同时读写会互相覆盖（各自内存态最后落盘的一方赢），
// 启动时用锁文件保证同一份 data/ 只有一个服务进程
const lockFile = path.join(config.dataDir, 'server.lock');
function acquireLock() {
  fs.mkdirSync(config.dataDir, { recursive: true });
  if (fs.existsSync(lockFile)) {
    try {
      const info = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      if (info?.pid && info.pid !== process.pid) {
        let alive;
        try {
          process.kill(info.pid, 0);
          alive = true;
        } catch (error) {
          alive = error.code === 'EPERM'; // 无权发信号但进程存在
        }
        if (alive) return info;
      }
    } catch {
      // 锁文件损坏视同残留，直接接管
    }
  }
  fs.writeFileSync(
    lockFile,
    JSON.stringify({ pid: process.pid, port: config.port, startedAt: new Date().toISOString() }),
  );
  return null;
}
const lockConflict = acquireLock();
if (lockConflict) {
  console.error(
    `[storyboard-workbench] data/ 正被另一个服务进程使用 (pid=${lockConflict.pid}${lockConflict.port ? `, port=${lockConflict.port}` : ''})`,
  );
  console.error(
    '[storyboard-workbench] 请先关闭那个进程再启动；若它已不存在，删除 data/server.lock 即可',
  );
  process.exit(1);
}

const settings = new Settings(config.dataDir);
if (settings.data.apiKey) config.aiclone.apiKey = settings.data.apiKey;
if (settings.data.promptLang === 'zh' || settings.data.promptLang === 'en') {
  config.promptLang = settings.data.promptLang;
}
if (AUDIO_PROVIDERS.includes(settings.data.audioProvider)) {
  config.audio.provider = settings.data.audioProvider;
}
if (settings.data.audioBaseUrl) {
  config.audio.baseUrl = settings.data.audioBaseUrl.replace(/\/+$/, '');
}
if (AUDIO_INFER_MODES.includes(settings.data.audioInferMode)) {
  config.audio.inferMode = settings.data.audioInferMode;
}
if (settings.data.volcApiKey) {
  config.audio.volcengine.apiKey = settings.data.volcApiKey;
}
if (VOLC_RESOURCE_IDS.includes(settings.data.volcResourceId)) {
  config.audio.volcengine.resourceId = settings.data.volcResourceId;
}
if (settings.data.volcSpeaker) {
  config.audio.volcengine.speaker = settings.data.volcSpeaker;
}
if (typeof settings.data.volcModel === 'string') {
  config.audio.volcengine.model = settings.data.volcModel;
}
if (VOLC_FORMATS.includes(settings.data.volcFormat)) {
  config.audio.volcengine.format = settings.data.volcFormat;
}
if (VOLC_SAMPLE_RATES.includes(settings.data.volcSampleRate)) {
  config.audio.volcengine.sampleRate = settings.data.volcSampleRate;
}
if (VOLC_BIT_RATES.includes(settings.data.volcBitRate)) {
  config.audio.volcengine.bitRate = settings.data.volcBitRate;
}
if (Number.isInteger(settings.data.volcSpeechRate)) {
  config.audio.volcengine.speechRate = settings.data.volcSpeechRate;
}
if (Number.isInteger(settings.data.volcLoudnessRate)) {
  config.audio.volcengine.loudnessRate = settings.data.volcLoudnessRate;
}
if (Number.isInteger(settings.data.volcPitch)) {
  config.audio.volcengine.pitch = settings.data.volcPitch;
}
if (Number.isInteger(settings.data.volcConcurrency)) {
  config.audio.volcengine.concurrency = settings.data.volcConcurrency;
}
if (typeof settings.data.volcContextText === 'string') {
  config.audio.volcengine.contextText = settings.data.volcContextText;
}
if (Array.isArray(settings.data.volcVoices)) {
  config.audio.volcengine.voices = settings.data.volcVoices;
}
if (IMAGE_SIZES.includes(settings.data.imageSize)) {
  config.imageSize = settings.data.imageSize;
}
for (const key of Object.keys(SETTING_LIMITS)) {
  if (Number.isInteger(settings.data[key])) config[key] = settings.data[key];
}

const voice = new VoiceStore(config.audio.voiceDir);
const audioProviderCache = new Map();
const usage = new Usage(config.dataDir);

function audioProviderName() {
  return AUDIO_PROVIDERS.includes(config.audio.provider) ? config.audio.provider : 'indextts';
}

function getAudioProviderByName(name) {
  const key = AUDIO_PROVIDERS.includes(name) ? name : 'indextts';
  if (!audioProviderCache.has(key)) {
    audioProviderCache.set(key, createAudioProvider(config, key));
  }
  return audioProviderCache.get(key);
}

function currentAudioProvider() {
  return getAudioProviderByName(audioProviderName());
}

function audioPayload() {
  const current = voice.get();
  const provider = audioProviderName();
  const volc = config.audio.volcengine;
  const ready =
    provider === 'volcengine'
      ? Boolean(volc.apiKey && volc.speaker)
      : current.exists;
  return {
    provider,
    providerLabel: AUDIO_PROVIDER_LABELS[provider] || provider,
    ready,
    baseUrl: config.audio.baseUrl,
    inferMode: config.audio.inferMode,
    hasVoice: current.exists,
    voiceName: current.name,
    voiceDurationSec: current.durationSec,
    voiceUpdatedAt: current.updatedAt,
    voiceUrl: current.exists
      ? `/api/voice/file?v=${encodeURIComponent(current.updatedAt || '')}`
      : null,
    volc: {
      endpoint: volc.endpoint,
      hasKey: Boolean(volc.apiKey),
      keyHint: maskKey(volc.apiKey),
      resourceId: volc.resourceId,
      speaker: volc.speaker,
      model: volc.model,
      format: volc.format,
      sampleRate: volc.format === 'ogg_opus' ? 48000 : volc.sampleRate,
      bitRate: volc.bitRate,
      speechRate: volc.speechRate,
      loudnessRate: volc.loudnessRate,
      pitch: volc.pitch,
      contextText: volc.contextText,
      concurrency: volc.concurrency,
      voices: Array.isArray(volc.voices) ? volc.voices : [],
    },
  };
}

const PROVIDER_LABELS = { mock: '本地占位', aiclone: 'AIClone', openai: 'OpenAI 兼容' };
const LIMIT_LABELS = { concurrency: '并发数', maxBatch: '单次批量上限' };
const DEFAULT_PROJECT_NAME = '未命名项目';
const providerCache = new Map();

function providerName() {
  const saved = settings.data.provider;
  if (saved === 'mock' || saved === 'aiclone' || saved === 'openai') return saved;
  if (config.provider === 'auto') return 'aiclone';
  return config.provider;
}

function currentProvider() {
  const name = providerName();
  if (!providerCache.has(name)) {
    providerCache.set(name, createProvider(config, name, settings.data.imageModel));
  }
  const provider = providerCache.get(name);
  if (provider.name === 'aiclone' && settings.data.imageModel)
    provider.model = settings.data.imageModel;
  return provider;
}

function maskKey(key) {
  const value = String(key || '');
  if (!value) return '';
  if (value.length <= 10) return `${value.slice(0, 2)}****`;
  return `${value.slice(0, 5)}****${value.slice(-4)}`;
}

function providerHasKey(provider) {
  if (provider.name === 'mock') return true;
  if (provider.name === 'aiclone') return Boolean(config.aiclone.apiKey);
  return Boolean(config.openai.apiKey || Object.keys(config.openai.extraHeaders).length);
}

const clients = new Set();
function broadcast(payload) {
  const line = `data: ${JSON.stringify(payload)}\n\n`;
  for (const res of clients) {
    try {
      res.write(line);
    } catch {
      clients.delete(res);
    }
  }
}

const projects = new ProjectManager({
  dataDir: config.dataDir,
  config,
  getProvider: currentProvider,
  getAudioProvider: currentAudioProvider,
  getVoice: () => voice.get(),
  broadcast,
  usage,
});

const MISSING_KEY_ERROR = /未配置\s*AICLONE_API_KEY/;
const CREDENTIAL_ERROR =
  /未配置\s*AICLONE_API_KEY|HTTP\s*(401|402|403)|unauthorized|invalid.{0,20}key/i;

function clearCredentialErrors(matcher) {
  if (!providerHasKey(currentProvider())) return 0;
  let changed = 0;
  for (const runtime of projects.openWithError(matcher)) {
    let touched = false;
    for (const node of runtime.store.data.nodes) {
      const run = node.data?.run;
      if (run?.status !== 'error' || !run.error || !matcher.test(run.error)) continue;
      node.data.run = {
        ...run,
        status: run.candidates.length ? 'done' : 'idle',
        error: null,
        signature: '',
        progress: null,
        updatedAt: new Date().toISOString(),
      };
      broadcast({ type: 'run', projectId: runtime.id, nodeId: node.id, run: node.data.run });
      touched = true;
      changed += 1;
    }
    if (touched) runtime.store.save();
  }
  return changed;
}

// 之前因缺少 Key 失败的镜头，在 Key 就绪后不应继续显示旧报错
clearCredentialErrors(MISSING_KEY_ERROR);

function publicConfig() {
  const provider = currentProvider();
  return {
    provider: provider.name,
    providerLabel: PROVIDER_LABELS[provider.name] || provider.name,
    model: provider.model,
    models: provider.models || [],
    size: config.imageSize || DEFAULT_IMAGE_SIZE,
    promptLang: config.promptLang,
    appendNegative: config.appendNegative,
    dailyCap: config.dailyCap,
    usage: usage.count(),
    concurrency: config.concurrency,
    maxBatch: config.maxBatch,
    hasKey: providerHasKey(provider),
    keyHint: maskKey(config.aiclone.apiKey),
    audio: audioPayload(),
  };
}

function settingsPayload() {
  const provider = currentProvider();
  return {
    provider: provider.name,
    providerLabel: PROVIDER_LABELS[provider.name] || provider.name,
    imageModel:
      provider.name === 'aiclone'
        ? provider.model
        : settings.data.imageModel || config.aiclone.model,
    models: AICLONE_MODELS,
    hasKey: Boolean(config.aiclone.apiKey),
    keyHint: maskKey(config.aiclone.apiKey),
    promptLang: config.promptLang,
    size: config.imageSize || DEFAULT_IMAGE_SIZE,
    dailyCap: config.dailyCap,
    usage: usage.count(),
    concurrency: config.concurrency,
    maxBatch: config.maxBatch,
    audio: audioPayload(),
  };
}

function projectPayload(runtime) {
  return {
    meta: runtime.store.data.meta,
    nodes: runtime.store.data.nodes,
    edges: runtime.store.data.edges,
    config: publicConfig(),
  };
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '64mb' }));

app.get('/api/health', (req, res) => {
  const provider = currentProvider();
  res.json({
    ok: true,
    provider: provider.name,
    model: provider.model,
    projects: projects.list().length,
  });
});

app.get('/api/projects', (req, res) => {
  res.json({ projects: projects.list(), trash: projects.trashSummary() });
});

app.delete('/api/trash', (req, res) => {
  const result = projects.emptyTrash();
  res.json({ ok: true, ...result, trash: projects.trashSummary() });
});

app.post('/api/projects', (req, res) => {
  const project = projects.create(req.body?.name);
  res.json({ project });
});

app.patch('/api/projects/:projectId', (req, res) => {
  const project = projects.rename(req.params.projectId, req.body?.name);
  if (!project) {
    res.status(404).json({ error: '项目不存在' });
    return;
  }
  res.json({ project });
});

app.delete('/api/projects/:projectId', (req, res) => {
  const target = projects.remove(req.params.projectId);
  if (!target) {
    res.status(404).json({ error: '项目不存在' });
    return;
  }
  res.json({ ok: true });
});

app.get('/api/settings', (req, res) => {
  res.json(settingsPayload());
});

app.patch('/api/settings', (req, res) => {
  const body = req.body || {};
  const patch = {};

  if (body.provider === 'aiclone' || body.provider === 'mock') {
    patch.provider = body.provider;
  }
  if (typeof body.imageModel === 'string') {
    if (!AICLONE_MODELS.some((model) => model.id === body.imageModel)) {
      res.status(400).json({ error: '不支持的生图模型' });
      return;
    }
    patch.imageModel = body.imageModel;
  }
  if (typeof body.apiKey === 'string' && body.apiKey.trim()) {
    patch.apiKey = body.apiKey.trim();
  }
  if (body.promptLang === 'zh' || body.promptLang === 'en') {
    patch.promptLang = body.promptLang;
  }
  if (body.imageSize !== undefined) {
    if (!IMAGE_SIZES.includes(body.imageSize)) {
      res.status(400).json({ error: `生图比例仅支持 ${IMAGE_SIZES.join(' / ')}` });
      return;
    }
    patch.imageSize = body.imageSize;
  }
  if (body.audioProvider !== undefined) {
    if (!AUDIO_PROVIDERS.includes(body.audioProvider)) {
      res.status(400).json({ error: `语音引擎仅支持 ${AUDIO_PROVIDERS.join(' / ')}` });
      return;
    }
    patch.audioProvider = body.audioProvider;
  }
  if (typeof body.audioBaseUrl === 'string') {
    const value = body.audioBaseUrl.trim().replace(/\/+$/, '');
    if (value && !/^https?:\/\//i.test(value)) {
      res.status(400).json({ error: 'IndexTTS 地址需以 http:// 或 https:// 开头' });
      return;
    }
    patch.audioBaseUrl = value || 'http://127.0.0.1:7860';
  }
  if (body.audioInferMode !== undefined) {
    if (!AUDIO_INFER_MODES.includes(body.audioInferMode)) {
      res.status(400).json({ error: '推理模式需为「普通推理」或「批次推理」' });
      return;
    }
    patch.audioInferMode = body.audioInferMode;
  }
  if (typeof body.volcApiKey === 'string' && body.volcApiKey.trim()) {
    patch.volcApiKey = body.volcApiKey.trim();
  }
  if (body.volcResourceId !== undefined) {
    if (!VOLC_RESOURCE_IDS.includes(body.volcResourceId)) {
      res.status(400).json({ error: `豆包模型版本仅支持 ${VOLC_RESOURCE_IDS.join(' / ')}` });
      return;
    }
    patch.volcResourceId = body.volcResourceId;
  }
  if (typeof body.volcSpeaker === 'string' && body.volcSpeaker.trim()) {
    patch.volcSpeaker = body.volcSpeaker.trim();
  }
  if (typeof body.volcModel === 'string') {
    patch.volcModel = body.volcModel.trim();
  }
  if (body.volcFormat !== undefined) {
    if (!VOLC_FORMATS.includes(body.volcFormat)) {
      res.status(400).json({ error: `音频格式仅支持 ${VOLC_FORMATS.join(' / ')}` });
      return;
    }
    patch.volcFormat = body.volcFormat;
  }
  if (body.volcSampleRate !== undefined) {
    const value = Number(body.volcSampleRate);
    if (!VOLC_SAMPLE_RATES.includes(value)) {
      res.status(400).json({ error: `采样率仅支持 ${VOLC_SAMPLE_RATES.join(' / ')} Hz` });
      return;
    }
    patch.volcSampleRate = value;
  }
  if (body.volcBitRate !== undefined) {
    const value = Number(body.volcBitRate);
    if (!VOLC_BIT_RATES.includes(value)) {
      res.status(400).json({ error: `比特率仅支持 ${VOLC_BIT_RATES.join(' / ')} bps` });
      return;
    }
    patch.volcBitRate = value;
  }
  const volcRangeFields = [
    ['volcSpeechRate', '语速', VOLC_RANGES.speechRate],
    ['volcLoudnessRate', '音量', VOLC_RANGES.loudnessRate],
    ['volcPitch', '音调', VOLC_RANGES.pitch],
    ['volcConcurrency', '豆包语音并发数', VOLC_RANGES.concurrency],
  ];
  for (const [key, label, [min, max]] of volcRangeFields) {
    if (body[key] === undefined) continue;
    const value = Number(body[key]);
    if (!Number.isInteger(value) || value < min || value > max) {
      res.status(400).json({ error: `${label}需为 ${min} 到 ${max} 的整数` });
      return;
    }
    patch[key] = value;
  }
  if (typeof body.volcContextText === 'string') {
    patch.volcContextText = body.volcContextText.trim();
  }
  for (const key of Object.keys(SETTING_LIMITS)) {
    if (body[key] === undefined) continue;
    const value = Number(body[key]);
    const [min, max] = SETTING_LIMITS[key];
    if (!Number.isInteger(value) || value < min || value > max) {
      res.status(400).json({ error: `${LIMIT_LABELS[key]}需为 ${min}-${max} 的整数` });
      return;
    }
    patch[key] = value;
  }
  if (!Object.keys(patch).length) {
    res.status(400).json({ error: '没有可保存的设置' });
    return;
  }

  settings.patch(patch);
  if (patch.apiKey) config.aiclone.apiKey = patch.apiKey;
  if (patch.promptLang) config.promptLang = patch.promptLang;
  if (patch.imageSize) config.imageSize = patch.imageSize;
  if (patch.audioProvider) config.audio.provider = patch.audioProvider;
  if (patch.audioBaseUrl) config.audio.baseUrl = patch.audioBaseUrl;
  if (patch.audioInferMode) config.audio.inferMode = patch.audioInferMode;
  if (patch.volcApiKey) config.audio.volcengine.apiKey = patch.volcApiKey;
  if (patch.volcResourceId) config.audio.volcengine.resourceId = patch.volcResourceId;
  if (patch.volcSpeaker) config.audio.volcengine.speaker = patch.volcSpeaker;
  if (patch.volcModel !== undefined) config.audio.volcengine.model = patch.volcModel;
  if (patch.volcFormat) config.audio.volcengine.format = patch.volcFormat;
  if (patch.volcSampleRate !== undefined) config.audio.volcengine.sampleRate = patch.volcSampleRate;
  if (patch.volcBitRate !== undefined) config.audio.volcengine.bitRate = patch.volcBitRate;
  if (patch.volcSpeechRate !== undefined) config.audio.volcengine.speechRate = patch.volcSpeechRate;
  if (patch.volcLoudnessRate !== undefined) {
    config.audio.volcengine.loudnessRate = patch.volcLoudnessRate;
  }
  if (patch.volcPitch !== undefined) config.audio.volcengine.pitch = patch.volcPitch;
  if (patch.volcConcurrency !== undefined) {
    config.audio.volcengine.concurrency = patch.volcConcurrency;
  }
  if (patch.volcContextText !== undefined) config.audio.volcengine.contextText = patch.volcContextText;
  for (const key of Object.keys(SETTING_LIMITS)) {
    if (patch[key] !== undefined) config[key] = patch[key];
  }
  const provider = currentProvider();
  if (patch.imageModel && provider.name === 'aiclone') provider.model = patch.imageModel;
  if (patch.apiKey) clearCredentialErrors(CREDENTIAL_ERROR);
  if (patch.concurrency !== undefined) {
    for (const runtime of projects.runtimes.values()) runtime.jobs.refresh();
  }
  if (patch.volcConcurrency !== undefined) {
    for (const runtime of projects.runtimes.values()) runtime.audioJobs.refresh();
  }

  broadcast({ type: 'settings', config: publicConfig() });
  res.json({ settings: settingsPayload(), config: publicConfig() });
});

app.get('/api/audio/health', async (req, res) => {
  const raw = typeof req.query.baseUrl === 'string' ? req.query.baseUrl.trim() : '';
  const baseUrl = raw ? raw.replace(/\/+$/, '') : config.audio.baseUrl;
  if (raw && !/^https?:\/\//i.test(raw)) {
    res.status(400).json({ ok: false, baseUrl, error: '地址需以 http:// 或 https:// 开头' });
    return;
  }
  res.json({ ...(await getAudioProviderByName('indextts').health(baseUrl)), baseUrl });
});

app.post('/api/audio/test', async (req, res) => {
  const body = req.body || {};
  const targetProvider = AUDIO_PROVIDERS.includes(body.provider)
    ? body.provider
    : audioProviderName();
  if (targetProvider === 'indextts') {
    const raw = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : '';
    const baseUrl = raw ? raw.replace(/\/+$/, '') : config.audio.baseUrl;
    if (raw && !/^https?:\/\//i.test(raw)) {
      res.status(400).json({ ok: false, provider: 'indextts', baseUrl, error: '地址需以 http:// 或 https:// 开头' });
      return;
    }
    res.json({
      ...(await getAudioProviderByName('indextts').health(baseUrl)),
      provider: 'indextts',
      baseUrl,
    });
    return;
  }

  const result = await getAudioProviderByName('volcengine').test({
    apiKey: typeof body.apiKey === 'string' ? body.apiKey.trim() : '',
    resourceId: body.resourceId,
    speaker: typeof body.speaker === 'string' ? body.speaker.trim() : undefined,
    model: typeof body.model === 'string' ? body.model.trim() : undefined,
    format: body.format,
    sampleRate: body.sampleRate,
    bitRate: body.bitRate,
    speechRate: body.speechRate,
    loudnessRate: body.loudnessRate,
    pitch: body.pitch,
    contextText: typeof body.contextText === 'string' ? body.contextText.trim() : undefined,
    text: typeof body.text === 'string' ? body.text : undefined,
  });
  res.json(result);
});

function saveVolcVoices(nextList) {
  const normalized = normalizeVolcVoices(nextList);
  settings.patch({ volcVoices: normalized });
  config.audio.volcengine.voices = normalized;
  broadcast({ type: 'settings', config: publicConfig() });
  return normalized;
}

function applyVoiceQueryToEntry(entry, info) {
  return {
    ...entry,
    status: info.status,
    statusLabel: info.statusLabel,
    ready: info.ready,
    language: info.language,
    languageLabel: info.languageLabel,
    availableTrainingTimes: info.availableTrainingTimes,
    modelType: info.modelType,
    checkedAt: new Date().toISOString(),
  };
}

app.post('/api/audio/volc/voice/query', async (req, res) => {
  const body = req.body || {};
  const id = typeof body.speakerId === 'string' ? body.speakerId.trim() : '';
  const isCustom = Boolean(body.isCustom);
  const customSpeakerId =
    typeof body.customSpeakerId === 'string' && body.customSpeakerId.trim()
      ? body.customSpeakerId.trim()
      : isCustom
        ? id
        : '';
  const speakerId = customSpeakerId ? 'custom_speaker_id' : id;

  try {
    const info = await getAudioProviderByName('volcengine').getVoice({
      speakerId,
      customSpeakerId,
      apiKey: typeof body.apiKey === 'string' ? body.apiKey.trim() : '',
    });
    const targetId = customSpeakerId || id;
    const current = Array.isArray(config.audio.volcengine.voices)
      ? config.audio.volcengine.voices
      : [];
    const index = current.findIndex((item) => item.id === targetId);
    if (index >= 0) {
      const updated = [...current];
      updated[index] = applyVoiceQueryToEntry(updated[index], info);
      saveVolcVoices(updated);
    }
    res.json({ ok: true, voice: info, audio: audioPayload() });
  } catch (error) {
    res.status(error.status || 400).json({ ok: false, error: error.message || String(error) });
  }
});

app.post('/api/audio/volc/voices', async (req, res) => {
  const body = req.body || {};
  const id = typeof body.id === 'string' ? body.id.trim() : '';
  if (!id) {
    res.status(400).json({ error: '音色 ID 不能为空' });
    return;
  }
  const resourceId = VOLC_RESOURCE_IDS.includes(body.resourceId)
    ? body.resourceId
    : config.audio.volcengine.resourceId || 'seed-icl-2.0';
  const label = typeof body.label === 'string' ? body.label.trim().slice(0, 80) : '';
  const isCustom = resourceId === 'seed-icl-2.0' && Boolean(body.isCustom);
  const shouldVerify = resourceId === 'seed-icl-2.0' && body.verify !== false;
  const effectiveApiKey =
    (typeof body.apiKey === 'string' ? body.apiKey.trim() : '') ||
    config.audio.volcengine.apiKey ||
    '';

  let entry = {
    id,
    label,
    resourceId,
    isCustom,
    status: null,
    statusLabel: '',
    ready: null,
    language: null,
    languageLabel: '',
    availableTrainingTimes: null,
    modelType: null,
    checkedAt: null,
  };
  let demoAudio = '';
  let verifyWarning = '';

  if (shouldVerify) {
    if (!effectiveApiKey) {
      verifyWarning = '尚未配置 API Key，已先添加到列表，配置后可刷新状态';
    } else {
      try {
        const info = await getAudioProviderByName('volcengine').getVoice({
          speakerId: isCustom ? 'custom_speaker_id' : id,
          customSpeakerId: isCustom ? id : '',
          apiKey: effectiveApiKey,
        });
        entry = applyVoiceQueryToEntry(entry, info);
        demoAudio = info.demoAudio || '';
      } catch (error) {
        res.status(error.status || 400).json({ error: error.message || String(error) });
        return;
      }
    }
  }

  const current = Array.isArray(config.audio.volcengine.voices)
    ? config.audio.volcengine.voices
    : [];
  const existingIndex = current.findIndex((item) => item.id === id);
  const next = [...current];
  if (existingIndex >= 0) {
    next[existingIndex] = {
      ...next[existingIndex],
      ...entry,
      label: label || next[existingIndex].label || '',
    };
  } else {
    next.unshift(entry);
  }
  const saved = saveVolcVoices(next);
  const savedEntry = saved.find((item) => item.id === id) || entry;
  res.json({
    ok: true,
    voice: savedEntry,
    demoAudio,
    verifyWarning: verifyWarning || undefined,
    audio: audioPayload(),
  });
});

app.delete('/api/audio/volc/voices/:id', (req, res) => {
  const targetId = String(req.params.id || '').trim();
  const current = Array.isArray(config.audio.volcengine.voices)
    ? config.audio.volcengine.voices
    : [];
  const next = current.filter((item) => item.id !== targetId);
  saveVolcVoices(next);
  res.json({ ok: true, audio: audioPayload() });
});

const VOICE_MAX_BYTES = 32 * 1024 * 1024;
const voiceBody = express.raw({
  type: ['audio/*', 'application/octet-stream'],
  limit: VOICE_MAX_BYTES,
});

app.post('/api/voice', voiceBody, async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) {
    res.status(400).json({ error: '没有收到参考音频' });
    return;
  }
  const mime = String(req.headers['content-type'] || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (!mime.startsWith('audio/') && mime !== 'application/octet-stream') {
    res.status(400).json({ error: '请选择 WAV / MP3 / M4A / FLAC / OGG 音频' });
    return;
  }
  fs.mkdirSync(config.audio.voiceDir, { recursive: true });
  const tmp = path.join(config.audio.voiceDir, `upload-${Date.now().toString(36)}.tmp`);
  try {
    fs.writeFileSync(tmp, req.body);
    const meta = await probeAudio(config.ffprobePath, tmp);
    const rawName = req.headers['x-file-name'];
    let originalName = 'reference.wav';
    if (rawName) {
      try {
        originalName = decodeURIComponent(String(rawName));
      } catch {
        originalName = String(rawName);
      }
    }
    const saved = voice.save({ data: req.body, mime, originalName });
    voice.setMeta({
      filename: saved.filename,
      name: originalName,
      mime: mime === 'application/octet-stream' ? saved.mime : mime,
      durationSec: meta.durationSec,
    });
    res.json({ audio: audioPayload() });
  } catch (error) {
    res.status(400).json({ error: `无法读取参考音频：${error.message}` });
  } finally {
    fs.rmSync(tmp, { force: true });
  }
});

app.get('/api/voice/file', (req, res) => {
  const current = voice.get();
  if (!current.exists) {
    res.status(404).json({ error: '还没有参考音频' });
    return;
  }
  res.set('Cache-Control', 'private, max-age=3600');
  res.type(current.mime || 'audio/wav');
  res.sendFile(current.path);
});

app.delete('/api/voice', (req, res) => {
  voice.clear();
  res.json({ audio: audioPayload() });
});

app.get('/api/events', (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
  res.write(`retry: 3000\n\n`);
  // 客户端断开时 socket 会异步抛 ECONNRESET，不挂 error 监听会崩掉整个进程
  res.on('error', () => {});
  res.socket?.on('error', () => {});
  clients.add(res);
  const ping = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(ping);
      clients.delete(res);
    }
  }, 25000);
  req.on('close', () => {
    clearInterval(ping);
    clients.delete(res);
  });
});

const UPLOAD_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']);
const UPLOAD_MAX_BYTES = 32 * 1024 * 1024;
const imageBody = express.raw({
  type: ['image/*', 'application/octet-stream'],
  limit: UPLOAD_MAX_BYTES,
});

const VIDEO_MAX_BYTES = 256 * 1024 * 1024;

function removeVideoAssets(store, nodeId, video) {
  if (!video) return;
  const names = [
    video.filename,
    video.posterUrl ? path.basename(video.posterUrl.split('?')[0]) : '',
  ];
  for (const name of names) {
    if (!name) continue;
    try {
      fs.rmSync(path.join(store.assetsDir, nodeId, name), { force: true });
    } catch {
      // 文件已被删除时忽略
    }
  }
}

// 流式保存上传视频：边收边写盘，避免大文件整包读进内存
function saveVideoUpload(req, destPath, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    const ws = fs.createWriteStream(destPath);
    const fail = (error) => {
      if (settled) return;
      settled = true;
      ws.destroy();
      ws.once('close', () => fs.rm(destPath, { force: true }, () => {}));
      reject(error);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        // 先暂停让上层把 413 响应发出去，未消费的请求体由 Node 随响应关闭连接
        req.pause();
        fail(
          Object.assign(new Error(`视频超过 ${Math.round(maxBytes / 1024 / 1024)} MB 上限`), {
            code: 'REQUEST_TOO_LARGE',
          }),
        );
        return;
      }
      if (!ws.write(chunk)) {
        req.pause();
        ws.once('drain', () => req.resume());
      }
    });
    req.on('end', () => {
      if (settled) return;
      ws.end();
      // 等 close（句柄真正释放）再 resolve，Windows 上 rename 一个还开着的文件会失败
      ws.once('close', () => {
        if (settled) return;
        settled = true;
        resolve(size);
      });
    });
    req.on('error', (error) => fail(error));
    req.on('close', () => {
      if (settled || ws.writableEnded) return;
      fail(new Error('上传中断'));
    });
    ws.on('error', (error) => fail(error));
  });
}

async function writeVideoPoster(runtime, nodeId, video, atSec) {
  const source = path.join(runtime.store.assetsDir, nodeId, video.filename);
  const posterName = `${video.filename.replace(/\.[^.]+$/, '')}-poster.jpg`;
  const posterPath = path.join(runtime.store.assetsDir, nodeId, posterName);
  const tmpPath = `${posterPath}.${Date.now().toString(36)}.tmp`;
  try {
    await extractPoster(config.ffmpegPath, source, tmpPath, atSec);
    fs.renameSync(tmpPath, posterPath);
    // 海报是同名覆盖，/assets 又是长缓存，靠 query 版本号让浏览器重新拉取
    video.posterUrl = `${runtime.assetBase}/${nodeId}/${posterName}?v=${Date.now().toString(36)}`;
  } catch {
    // 抽帧失败不影响视频使用，节点会退回首帧或占位图
  } finally {
    fs.rmSync(tmpPath, { force: true });
  }
}

const projectRouter = express.Router({ mergeParams: true });

projectRouter.use((req, res, next) => {
  const runtime = projects.open(req.params.projectId);
  if (!runtime) {
    res.status(404).json({ error: '项目不存在' });
    return;
  }
  req.project = runtime;
  next();
});

projectRouter.get('/project', (req, res) => {
  res.json(projectPayload(req.project));
});

projectRouter.post('/usage/reset', (req, res) => {
  res.json({ usage: usage.reset() });
});

projectRouter.post('/import', (req, res) => {
  const { store } = req.project;
  const { csv, name, sourceFile } = req.body || {};
  if (typeof csv !== 'string' || !csv.trim()) {
    res.status(400).json({ error: '缺少 CSV 文本' });
    return;
  }

  try {
    const rows = parseCsv(csv);
    const built = buildProject(rows, { name, sourceFile });
    if (!built.nodes.length) {
      res.status(400).json({ error: '没有解析出任何镜头', stats: built.stats });
      return;
    }

    const previous = new Map(store.data.nodes.map((n) => [n.id, n]));
    let reused = 0;
    for (const node of built.nodes) {
      const old = previous.get(node.id);
      if (
        old &&
        old.data.promptHash === node.data.promptHash &&
        Array.isArray(old.data.run?.candidates) &&
        old.data.run.candidates.length
      ) {
        node.data.run = old.data.run;
        reused += 1;
      }
    }

    const meta = { ...built.meta };
    const currentName = store.data.meta?.name;
    if (currentName && currentName !== DEFAULT_PROJECT_NAME) meta.name = currentName;

    // 音频节点独立于镜头，导入分镜只替换镜头，不删除已有音频
    const audioNodes = store.data.nodes.filter((node) => node.type === 'audio');
    const audioIds = new Set(audioNodes.map((node) => node.id));
    const lane = audioLane(built.nodes);
    if (audioNodes.some((node) => (Number(node.position?.y) || 0) < lane)) {
      const taken = [];
      const ordered = [...audioNodes].sort((a, b) => a.data.no - b.data.no);
      for (const node of ordered) {
        node.position = firstFreeAudioPosition(taken, lane);
        taken.push(node.position);
      }
    }
    store.replaceProject({
      nodes: [...built.nodes, ...audioNodes],
      edges: [
        ...built.edges,
        ...store.data.edges.filter(
          (edge) => audioIds.has(edge.source) && audioIds.has(edge.target),
        ),
      ],
      meta,
    });
    res.json({
      project: projectPayload(req.project),
      stats: { ...built.stats, reused },
    });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// 批量保存节点位置（多选拖动一次提交）；须注册在 /nodes/:id 之前
projectRouter.patch('/nodes/positions', (req, res) => {
  const { store } = req.project;
  const moves = Array.isArray(req.body?.moves) ? req.body.moves : [];
  let updated = 0;
  for (const move of moves) {
    const node = store.node(move?.id);
    const x = Number(move?.position?.x);
    const y = Number(move?.position?.y);
    if (!node || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    node.position = { x, y };
    updated += 1;
  }
  if (updated) store.save();
  res.json({ updated });
});

// 批量删除镜头与音频节点，生成的图片/音频随节点目录一起清理
projectRouter.post('/nodes/delete', (req, res) => {
  const { store, jobs, audioJobs } = req.project;
  const ids = Array.isArray(req.body?.ids)
    ? [...new Set(req.body.ids.map((id) => String(id || '')).filter(Boolean))]
    : [];
  if (!ids.length) {
    res.status(400).json({ error: '缺少要删除的节点 id' });
    return;
  }

  const removed = [];
  for (const id of ids) {
    const node = store.node(id);
    if (!node) continue;
    // 先停掉排队/进行中的任务，避免任务收尾时把已删节点写回内存或重新落盘
    (node.type === 'audio' ? audioJobs : jobs).cancel(node.id);
    store.removeNode(node.id);
    try {
      fs.rmSync(path.join(store.assetsDir, node.id), { recursive: true, force: true });
    } catch (error) {
      // 素材目录被占用时只记日志，节点本身已经删掉，不影响画布
      console.error(`[nodes] 清理 ${node.id} 的素材目录失败:`, error?.message || error);
    }
    removed.push(node.id);
  }

  if (!removed.length) {
    res.status(404).json({ error: '节点不存在' });
    return;
  }

  const removedSet = new Set(removed);
  store.data.edges = store.data.edges.filter(
    (edge) => !removedSet.has(edge.source) && !removedSet.has(edge.target),
  );
  const nodes = renumberAudio(store.data.nodes);
  store.save();
  res.json({ ok: true, removed, nodes, edges: store.data.edges });
});

projectRouter.patch('/nodes/:id', (req, res) => {
  const { store } = req.project;
  const node = store.node(req.params.id);
  if (!node) {
    res.status(404).json({ error: '节点不存在' });
    return;
  }

  const body = req.body || {};
  if (
    body.position &&
    Number.isFinite(Number(body.position.x)) &&
    Number.isFinite(Number(body.position.y))
  ) {
    node.position = { x: Number(body.position.x), y: Number(body.position.y) };
  }

  if (node.type !== 'audio') {
    const fields = ['caption', 'promptZh', 'promptEn', 'negativeZh', 'negativeEn', 'videoPrompt'];
    let promptsChanged = false;
    for (const field of fields) {
      if (typeof body[field] === 'string' && body[field] !== node.data[field]) {
        node.data[field] = body[field];
        if (field.startsWith('prompt') || field.startsWith('negative')) promptsChanged = true;
      }
    }
    if (promptsChanged) node.data.promptHash = hashPrompt(node.data);
  }

  store.save();
  res.json({ node });
});

projectRouter.post('/nodes/:id/generate', (req, res) => {
  const { store, jobs } = req.project;
  const node = store.node(req.params.id);
  if (!node) {
    res.status(404).json({ error: '节点不存在' });
    return;
  }
  if (node.type === 'audio') {
    res.status(400).json({ error: '这是音频节点，请使用音频生成接口' });
    return;
  }
  const result = jobs.enqueue([node.id], req.body || {});
  res.json({ ...result, node });
});

projectRouter.post('/nodes/:id/select', (req, res) => {
  const { store } = req.project;
  const node = store.node(req.params.id);
  if (!node) {
    res.status(404).json({ error: '节点不存在' });
    return;
  }
  if (node.type === 'audio') {
    res.status(400).json({ error: '这是音频节点，请使用音频候选接口' });
    return;
  }
  const candidateId = String(req.body?.candidateId || '');
  const exists = node.data.run.candidates.some((c) => c.id === candidateId);
  if (!exists) {
    res.status(400).json({ error: '候选图不存在' });
    return;
  }
  node.data.run.selectedId = candidateId;
  node.data.run.updatedAt = new Date().toISOString();
  store.save();
  res.json({ node });
});

projectRouter.post('/nodes/:id/upload', imageBody, (req, res) => {
  const { store, assetBase } = req.project;
  const node = store.node(req.params.id);
  if (!node) {
    res.status(404).json({ error: '节点不存在' });
    return;
  }

  if (node.type === 'audio') {
    res.status(400).json({ error: '音频节点不能上传首帧' });
    return;
  }
  if (!Buffer.isBuffer(req.body) || !req.body.length) {
    res.status(400).json({ error: '没有收到图片文件' });
    return;
  }
  const mime = String(req.headers['content-type'] || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (!UPLOAD_MIMES.has(mime)) {
    res.status(400).json({ error: '请选择 PNG / JPG / WebP / GIF / AVIF 图片' });
    return;
  }

  const asset = saveAsset(store.assetsDir, node.id, { data: req.body, mime }, assetBase);
  const run = node.data.run;
  const candidate = {
    id: asset.id,
    url: asset.url,
    filename: asset.filename,
    seed: null,
    size: '',
    provider: 'upload',
    model: 'local',
    promptHash: node.data.promptHash,
    createdAt: new Date().toISOString(),
  };
  run.candidates.push(candidate);
  run.selectedId = candidate.id;
  run.promptHash = node.data.promptHash;
  run.status = 'done';
  run.error = null;
  run.progress = null;
  run.updatedAt = candidate.createdAt;
  store.save();
  broadcast({ type: 'run', projectId: req.project.id, nodeId: node.id, run });
  res.json({ node, candidate });
});

projectRouter.delete('/nodes/:id/run', (req, res) => {
  const { store } = req.project;
  const node = store.node(req.params.id);
  if (!node) {
    res.status(404).json({ error: '节点不存在' });
    return;
  }
  if (node.type === 'audio') {
    res.status(400).json({ error: '这是音频节点，请使用音频清空接口' });
    return;
  }
  // 清空候选图时顺手回收文件，但镜头视频和它的海报还要留着
  const keep = [];
  const video = node.data.video;
  if (video?.filename) keep.push(video.filename);
  if (video?.posterUrl) keep.push(path.basename(video.posterUrl.split('?')[0]));
  node.data.run = {
    status: 'idle',
    candidates: [],
    selectedId: null,
    error: null,
    signature: '',
    promptHash: '',
    progress: null,
    updatedAt: new Date().toISOString(),
  };
  store.save();
  pruneAssets(store.assetsDir, node.id, keep);
  broadcast({ type: 'run', projectId: req.project.id, nodeId: node.id, run: node.data.run });
  res.json({ node });
});

projectRouter.post('/nodes/:id/video', async (req, res) => {
  const runtime = req.project;
  const { store, assetBase } = runtime;
  const node = store.node(req.params.id);
  if (!node) {
    res.status(404).json({ error: '节点不存在' });
    return;
  }
  if (node.type === 'audio') {
    res.status(400).json({ error: '音频节点不能上传镜头视频' });
    return;
  }
  const mime = String(req.headers['content-type'] || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (!mime.startsWith('video/') && mime !== 'application/octet-stream') {
    res.status(400).json({ error: '请选择 MP4 / MOV / WebM 等视频文件' });
    return;
  }

  const dir = path.join(store.assetsDir, node.id);
  const id = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  let filename;
  let source;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const tempPath = path.join(dir, `${id}.tmp`);
    const size = await saveVideoUpload(req, tempPath, VIDEO_MAX_BYTES);
    if (!size) {
      fs.rmSync(tempPath, { force: true });
      res.status(400).json({ error: '没有收到视频文件' });
      return;
    }
    // mime 给不出扩展名时用文件头嗅探，静态服务才能返回正确的 Content-Type
    let ext = extFromMime(mime, '');
    if (!ext) {
      const head = Buffer.alloc(16);
      const fd = fs.openSync(tempPath, 'r');
      try {
        fs.readSync(fd, head, 0, 16, 0);
      } finally {
        fs.closeSync(fd);
      }
      ext = sniffExt(head);
    }
    filename = `${id}.${ext}`;
    source = path.join(dir, filename);
    fs.renameSync(tempPath, source);
  } catch (error) {
    if (error.code === 'REQUEST_TOO_LARGE') {
      res
        .status(413)
        .json({ error: `视频超过 ${Math.round(VIDEO_MAX_BYTES / 1024 / 1024)} MB 上限` });
      return;
    }
    res.status(500).json({ error: `保存视频失败：${error.message}` });
    return;
  }

  let meta;
  try {
    meta = await probeVideo(config.ffprobePath, source);
  } catch (error) {
    fs.rmSync(source, { force: true });
    res.status(400).json({ error: `无法读取视频：${error.message}` });
    return;
  }

  removeVideoAssets(store, node.id, node.data.video);
  const video = {
    filename,
    url: `${assetBase}/${node.id}/${filename}`,
    posterUrl: null,
    durationSec: roundTo(meta.durationSec, 3),
    width: meta.width,
    height: meta.height,
    fps: roundTo(meta.fps, 2),
    inPoint: 0,
    addedAt: new Date().toISOString(),
  };
  await writeVideoPoster(runtime, node.id, video, Math.min(0.1, meta.durationSec / 2));
  node.data.video = video;
  store.save();
  res.json({ node, video });
});

projectRouter.patch('/nodes/:id/video', async (req, res) => {
  const runtime = req.project;
  const { store } = runtime;
  const node = store.node(req.params.id);
  if (!node) {
    res.status(404).json({ error: '节点不存在' });
    return;
  }
  if (node.type === 'audio') {
    res.status(400).json({ error: '音频节点没有镜头视频' });
    return;
  }
  const video = node.data.video;
  if (!video) {
    res.status(404).json({ error: '该镜头还没有上传视频' });
    return;
  }
  const value = Number(req.body?.inPoint);
  if (!Number.isFinite(value) || value < 0) {
    res.status(400).json({ error: '起点需为不小于 0 的秒数' });
    return;
  }
  const max = Math.max(0, video.durationSec - 0.1);
  video.inPoint = roundTo(Math.min(value, max), 3);
  await writeVideoPoster(runtime, node.id, video, video.inPoint + 0.05);
  node.data.video = video;
  store.save();
  res.json({ node });
});

projectRouter.delete('/nodes/:id/video', (req, res) => {
  const { store } = req.project;
  const node = store.node(req.params.id);
  if (!node) {
    res.status(404).json({ error: '节点不存在' });
    return;
  }
  if (node.type === 'audio') {
    res.status(400).json({ error: '音频节点没有镜头视频' });
    return;
  }
  removeVideoAssets(store, node.id, node.data.video);
  node.data.video = null;
  store.save();
  res.json({ node });
});

projectRouter.post('/jobs/cancel', (req, res) => {
  const image = req.project.jobs.cancelAll();
  const audio = req.project.audioJobs.cancelAll();
  res.json({ image, audio });
});

projectRouter.post('/jobs/:nodeId/cancel', (req, res) => {
  const node = req.project.store.node(req.params.nodeId);
  if (!node) {
    res.status(404).json({ error: '节点不存在' });
    return;
  }
  const state =
    node.type === 'audio'
      ? req.project.audioJobs.cancel(node.id)
      : req.project.jobs.cancel(node.id);
  res.json({ state });
});

projectRouter.post('/generate/batch', (req, res) => {
  const { store, jobs } = req.project;
  const body = req.body || {};
  const scope = body.scope === 'all' ? 'all' : 'missing';
  const nodes = store.data.nodes.filter((node) => node.type !== 'audio');
  const shotIds = new Set(nodes.map((node) => node.id));
  const ids = (
    Array.isArray(body.nodeIds) && body.nodeIds.length
      ? body.nodeIds
      : nodes
          .filter((node) => {
            if (scope === 'all') return true;
            const run = node.data.run;
            const stale = run.promptHash !== node.data.promptHash;
            return stale || run.status === 'error' || run.candidates.length === 0;
          })
          .map((node) => node.id)
  ).filter((id) => shotIds.has(id));

  if (ids.length > config.maxBatch) {
    res.status(400).json({
      error: `单次批量最多 ${config.maxBatch} 个镜头，当前请求 ${ids.length} 个`,
      maxBatch: config.maxBatch,
      requested: ids.length,
    });
    return;
  }

  const result = jobs.enqueue(ids, body);
  res.json({ ...result, total: ids.length });
});

function findAudioNode(req, res) {
  const node = req.project.store.node(req.params.id);
  if (!node) {
    res.status(404).json({ error: '音频节点不存在' });
    return null;
  }
  if (node.type !== 'audio') {
    res.status(400).json({ error: '不是音频节点' });
    return null;
  }
  return node;
}

projectRouter.post('/audio/split', (req, res) => {
  const chunks = splitAudioText(req.body?.text, req.body?.chunkChars);
  if (!chunks.length) {
    res.status(400).json({ error: '没有可拆分的文本' });
    return;
  }
  res.json({
    chunks,
    chars: chunks.reduce((sum, item) => sum + item.length, 0),
  });
});

projectRouter.post('/audio/nodes/batch', (req, res) => {
  const { store } = req.project;
  const texts = Array.isArray(req.body?.texts) ? req.body.texts : [];
  const cleaned = texts.map((item) => String(item || '').trim()).filter(Boolean);
  if (!cleaned.length) {
    res.status(400).json({ error: '没有可创建的文本' });
    return;
  }
  const nodes = [];
  const tail = orderedAudioNodes(store.data.nodes, store.data.edges).at(-1) || null;
  let no = nextAudioNo(store.data.nodes);
  for (const text of cleaned) {
    const node = createAudioNode({
      no: no++,
      text,
      position: audioPosition([...store.data.nodes, ...nodes]),
    });
    nodes.push(node);
  }
  for (const node of nodes) store.addNode(node);
  const edges = audioTailEdges(tail, nodes);
  if (edges.length) {
    store.data.edges.push(...edges);
    store.save();
  }
  res.json({ nodes, edges });
});

projectRouter.post('/audio/nodes', (req, res) => {
  const { store } = req.project;
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text) {
    res.status(400).json({ error: '文本不能为空' });
    return;
  }
  const tail = orderedAudioNodes(store.data.nodes, store.data.edges).at(-1) || null;
  const node = createAudioNode({
    no: nextAudioNo(store.data.nodes),
    text,
    position: audioPosition(store.data.nodes),
  });
  store.addNode(node);
  const edges = audioTailEdges(tail, [node]);
  if (edges.length) {
    store.data.edges.push(...edges);
    store.save();
  }
  res.json({ node, edges });
});

projectRouter.patch('/audio/nodes/:id', (req, res) => {
  const node = findAudioNode(req, res);
  if (!node) return;
  const { store } = req.project;
  const body = req.body || {};
  if (
    body.position &&
    Number.isFinite(Number(body.position.x)) &&
    Number.isFinite(Number(body.position.y))
  ) {
    node.position = { x: Number(body.position.x), y: Number(body.position.y) };
  }
  if (typeof body.text === 'string') {
    const text = body.text.trim();
    if (!text) {
      res.status(400).json({ error: '文本不能为空' });
      return;
    }
    if (text !== node.data.text) {
      node.data.text = text;
      node.data.textHash = hashAudio(text);
    }
  }
  if (typeof body.speaker === 'string') {
    node.data.speaker = body.speaker.trim();
  }
  if (typeof body.contextText === 'string') {
    node.data.contextText = body.contextText.trim();
  }
  store.save();
  res.json({ node });
});

projectRouter.delete('/audio/nodes/:id', (req, res) => {
  const node = findAudioNode(req, res);
  if (!node) return;
  const { store } = req.project;
  store.data.edges = store.data.edges.filter(
    (edge) => edge.source !== node.id && edge.target !== node.id,
  );
  store.removeNode(node.id);
  fs.rmSync(path.join(store.assetsDir, node.id), { recursive: true, force: true });
  const nodes = renumberAudio(store.data.nodes);
  store.save();
  res.json({ ok: true, removed: node.id, nodes, edges: store.data.edges });
});

projectRouter.put('/audio/links', (req, res) => {
  const { store } = req.project;
  const raw = Array.isArray(req.body?.links) ? req.body.links : [];
  const audio = store.data.nodes.filter((node) => node.type === 'audio');
  const byId = new Map(audio.map((node) => [node.id, node]));
  const next = new Map();
  const targets = new Set();
  for (const link of raw) {
    const source = String(link?.source || '');
    const target = String(link?.target || '');
    if (!byId.has(source) || !byId.has(target)) {
      res.status(400).json({ error: '连线只能连接画布中的音频节点' });
      return;
    }
    if (source === target) {
      res.status(400).json({ error: '音频节点不能连到自己' });
      return;
    }
    if (next.has(source) || targets.has(target)) {
      res.status(400).json({ error: '每个音频节点只能有一条进线和一条出线' });
      return;
    }
    next.set(source, target);
    targets.add(target);
  }
  for (const start of next.keys()) {
    const seen = new Set();
    let cursor = start;
    while (next.has(cursor)) {
      if (seen.has(cursor)) {
        res.status(400).json({ error: '音频连线不能形成环' });
        return;
      }
      seen.add(cursor);
      cursor = next.get(cursor);
    }
  }

  const links = [...next].map(([source, target]) => ({
    id: `audio-edge-${source}-${target}`,
    source,
    target,
    kind: 'audio',
  }));
  store.data.edges = [
    ...store.data.edges.filter((edge) => !byId.has(edge.source) || !byId.has(edge.target)),
    ...links,
  ];
  const ordered = orderedAudioNodes(store.data.nodes, store.data.edges);
  ordered.forEach((node, index) => {
    node.data.no = index + 1;
  });
  store.save();
  res.json({
    edges: store.data.edges,
    nodes: ordered.map((node) => ({ id: node.id, data: { no: node.data.no } })),
  });
});

projectRouter.post('/audio/nodes/:id/generate', (req, res) => {
  const node = findAudioNode(req, res);
  if (!node) return;
  try {
    const result = req.project.audioJobs.enqueue([node.id], req.body || {});
    res.json({ ...result, node });
  } catch (error) {
    res.status(error.status || 400).json({ error: error.message });
  }
});

projectRouter.post('/audio/nodes/:id/select', (req, res) => {
  const node = findAudioNode(req, res);
  if (!node) return;
  const candidateId = String(req.body?.candidateId || '');
  if (!node.data.run.candidates.some((candidate) => candidate.id === candidateId)) {
    res.status(400).json({ error: '音频候选不存在' });
    return;
  }
  node.data.run.selectedId = candidateId;
  node.data.run.updatedAt = new Date().toISOString();
  req.project.store.save();
  broadcast({ type: 'audio-run', projectId: req.project.id, nodeId: node.id, run: node.data.run });
  res.json({ node });
});

projectRouter.delete('/audio/nodes/:id/run', (req, res) => {
  const node = findAudioNode(req, res);
  if (!node) return;
  const updated = req.project.audioJobs.clear(node.id);
  res.json({ node: updated });
});

projectRouter.get('/audio/nodes/:id/peaks', async (req, res) => {
  const node = findAudioNode(req, res);
  if (!node) return;
  const { store } = req.project;
  const candidates = node.data.run.candidates || [];
  const wanted = String(req.query.candidateId || '');
  const candidate =
    candidates.find((item) => item.id === wanted) ||
    candidates.find((item) => item.id === node.data.run.selectedId) ||
    candidates[candidates.length - 1];
  if (!candidate) {
    res.json({ peaks: [] });
    return;
  }
  if (Array.isArray(candidate.peaks) && candidate.peaks.length) {
    res.json({ peaks: candidate.peaks });
    return;
  }
  try {
    const peaks = await audioPeaks(
      config.ffmpegPath,
      path.join(store.assetsDir, node.id, candidate.filename),
    );
    candidate.peaks = peaks;
    store.save();
    res.json({ peaks });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

projectRouter.post('/audio/generate/batch', (req, res) => {
  const { store, audioJobs } = req.project;
  const body = req.body || {};
  const audioNodes = store.data.nodes
    .filter((node) => node.type === 'audio')
    .sort((a, b) => Number(a.data.no) - Number(b.data.no));
  const ids =
    Array.isArray(body.nodeIds) && body.nodeIds.length
      ? body.nodeIds
      : audioNodes.map((node) => node.id);
  if (ids.length > config.maxBatch) {
    res.status(400).json({
      error: `单次批量最多 ${config.maxBatch} 个音频，当前请求 ${ids.length} 个`,
      maxBatch: config.maxBatch,
      requested: ids.length,
    });
    return;
  }
  try {
    const result = audioJobs.enqueue(ids, { force: Boolean(body.force) });
    res.json({ ...result, total: ids.length });
  } catch (error) {
    res.status(error.status || 400).json({ error: error.message });
  }
});

projectRouter.get('/audio/exports', (req, res) => {
  res.json(req.project.audioExports.list());
});

projectRouter.post('/audio/exports', (req, res) => {
  try {
    const job = req.project.audioExports.start(req.body || {});
    res.json({ job });
  } catch (error) {
    res
      .status(error.status || 400)
      .json({ error: error.message, missing: error.missing || undefined });
  }
});

projectRouter.post('/audio/exports/:id/cancel', (req, res) => {
  try {
    const job = req.project.audioExports.cancel(req.params.id);
    res.json({ job });
  } catch (error) {
    res.status(error.status || 400).json({ error: error.message });
  }
});

projectRouter.get('/exports', (req, res) => {
  res.json(req.project.exports.list());
});

projectRouter.post('/exports', (req, res) => {
  try {
    const job = req.project.exports.start(req.body || {});
    res.json({ job });
  } catch (error) {
    res
      .status(error.status || 400)
      .json({ error: error.message, missing: error.missing || undefined });
  }
});

projectRouter.get('/exports/:id', (req, res) => {
  const job = req.project.exports.get(req.params.id);
  if (!job) {
    res.status(404).json({ error: '合成任务不存在' });
    return;
  }
  res.json({ job });
});

projectRouter.post('/exports/:id/cancel', (req, res) => {
  try {
    const job = req.project.exports.cancel(req.params.id);
    res.json({ job });
  } catch (error) {
    res.status(error.status || 400).json({ error: error.message });
  }
});

app.use('/api/projects/:projectId', projectRouter);

const projectsRoot = path.join(config.dataDir, 'projects');
const assetStatic = express.static(projectsRoot, { maxAge: '30d', immutable: true });
const exportStatic = express.static(projectsRoot, { maxAge: '1h' });

// URL 是 /assets/<projectId>/<nodeId>/<file>，磁盘上是 projects/<projectId>/assets/...
// 只接管项目 ID，构建产物 /assets/index-*.js 要继续落到 dist 静态目录
app.use('/assets/:projectId', (req, res, next) => {
  if (!ID_PATTERN.test(req.params.projectId)) {
    next();
    return;
  }
  req.url = `/${req.params.projectId}/assets${req.url}`;
  assetStatic(req, res, next);
});

app.use('/exports/:projectId', (req, res, next) => {
  if (!ID_PATTERN.test(req.params.projectId)) {
    next();
    return;
  }
  req.url = `/${req.params.projectId}/exports${req.url}`;
  exportStatic(req, res, next);
});

if (fs.existsSync(config.webDist)) {
  app.use(express.static(config.webDist));
  app.get('*', (req, res, next) => {
    if (
      req.path.startsWith('/api/') ||
      req.path.startsWith('/assets/') ||
      req.path.startsWith('/exports/')
    ) {
      next();
      return;
    }
    res.sendFile(path.join(config.webDist, 'index.html'));
  });
}

app.use('/api', (req, res) => {
  res.status(404).json({ error: '接口不存在' });
});

app.use((error, req, res, next) => {
  if (error?.type === 'entity.too.large') {
    res.status(413).json({ error: '文件太大，请压缩后重试' });
    return;
  }
  console.error('[server]', error);
  if (res.headersSent) {
    next(error);
    return;
  }
  res.status(500).json({ error: error.message || '服务器错误' });
});

const server = app.listen(config.port, config.host, () => {
  const provider = currentProvider();
  console.log(`[storyboard-workbench] http://${config.host}:${config.port}`);
  console.log(
    `[storyboard-workbench] provider=${provider.name} model=${provider.model} size=${config.openai.size}`,
  );
  console.log(`[storyboard-workbench] data=${config.dataDir}`);
  if (provider.name === 'aiclone' && !config.aiclone.apiKey) {
    console.warn(
      '[storyboard-workbench] 未配置 AICLONE_API_KEY，请在页面「系统设置」中填写后再生成',
    );
  }
  if (provider.name === 'mock') {
    console.log('[storyboard-workbench] 已显式启用本地占位图（IMAGE_PROVIDER=mock），仅用于测试');
  }
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`端口 ${config.port} 已被占用，改 .env 里的 PORT 或释放端口`);
  } else {
    console.error(error);
  }
  process.exit(1);
});

// SSE 长连接不会自己结束，直接 server.close 会一直等它们，Ctrl+C 就挂住了
function shutdown() {
  for (const res of clients) {
    try {
      res.end();
    } catch {}
  }
  clients.clear();
  server.close(() => process.exit(0));
  // 个别连接卡住时兜底强制退出
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('exit', () => {
  projects.flushAll();
  try {
    const info = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    if (info?.pid === process.pid) fs.rmSync(lockFile, { force: true });
  } catch {}
});
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// 崩溃兜底：记录原因并保持进程存活，避免 --watch 频繁重启打断生成任务
const crashLogFile = path.join(config.dataDir, 'logs', 'server-error.log');
function logCrash(kind, error) {
  const stack = error?.stack || String(error);
  console.error(`[server] ${kind}:\n${stack}`);
  try {
    fs.mkdirSync(path.dirname(crashLogFile), { recursive: true });
    fs.appendFileSync(crashLogFile, `[${new Date().toISOString()}] ${kind}\n${stack}\n\n`);
  } catch {}
}
process.on('uncaughtException', (error) => logCrash('uncaughtException', error));
process.on('unhandledRejection', (error) => logCrash('unhandledRejection', error));

import fs from 'node:fs';
import path from 'node:path';
import { readJsonSafe, writeJsonAtomic } from './utils/json-file.mjs';
import { AUDIO_PROVIDERS } from './providers/audio.mjs';
import {
  VOLC_BIT_RATES,
  VOLC_FORMATS,
  VOLC_RANGES,
  VOLC_RESOURCE_IDS,
  VOLC_SAMPLE_RATES,
} from './providers/volcengine-tts.mjs';

export const AUDIO_INFER_MODES = ['普通推理', '批次推理'];

export const IMAGE_SIZES = ['1:1', '4:3', '3:4', '16:9', '9:16'];

export const DEFAULT_IMAGE_SIZE = '16:9';

const FIELDS = [
  'provider',
  'imageModel',
  'apiKey',
  'promptLang',
  'imageSize',
  'audioProvider',
  'audioBaseUrl',
  'audioInferMode',
  'volcApiKey',
  'volcResourceId',
  'volcSpeaker',
  'volcFormat',
];

// 允许传空字符串显式清空的可选文本字段
const CLEARABLE_FIELDS = ['volcModel', 'volcContextText'];

export const SETTING_LIMITS = {
  concurrency: [1, 8],
  maxBatch: [1, 500],
};

const VOLC_INT_LIMITS = {
  volcSpeechRate: VOLC_RANGES.speechRate,
  volcLoudnessRate: VOLC_RANGES.loudnessRate,
  volcPitch: VOLC_RANGES.pitch,
  volcConcurrency: VOLC_RANGES.concurrency,
};

const MAX_VOLC_VOICES = 200;

export function normalizeVolcVoices(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const list = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const resourceId = VOLC_RESOURCE_IDS.includes(item.resourceId)
      ? item.resourceId
      : 'seed-icl-2.0';
    const label = typeof item.label === 'string' ? item.label.trim().slice(0, 80) : '';
    const status =
      item.status !== null && item.status !== undefined && Number.isInteger(Number(item.status))
        ? Number(item.status)
        : null;
    const language =
      item.language !== null &&
      item.language !== undefined &&
      Number.isInteger(Number(item.language))
        ? Number(item.language)
        : null;
    const availableTrainingTimes =
      item.availableTrainingTimes !== null &&
      item.availableTrainingTimes !== undefined &&
      Number.isInteger(Number(item.availableTrainingTimes))
        ? Number(item.availableTrainingTimes)
        : null;
    const modelType =
      item.modelType !== null &&
      item.modelType !== undefined &&
      Number.isInteger(Number(item.modelType))
        ? Number(item.modelType)
        : null;
    list.push({
      id,
      label,
      resourceId,
      isCustom: Boolean(item.isCustom),
      status,
      statusLabel: typeof item.statusLabel === 'string' ? item.statusLabel.trim() : '',
      ready: typeof item.ready === 'boolean' ? item.ready : null,
      language,
      languageLabel: typeof item.languageLabel === 'string' ? item.languageLabel.trim() : '',
      availableTrainingTimes,
      modelType,
      checkedAt: typeof item.checkedAt === 'string' ? item.checkedAt : null,
    });
    if (list.length >= MAX_VOLC_VOICES) break;
  }
  return list;
}

function normalize(raw) {
  const data = {};
  if (!raw || typeof raw !== 'object') return data;
  for (const key of FIELDS) {
    if (typeof raw[key] === 'string' && raw[key].trim()) {
      const value = raw[key].trim();
      if (key === 'audioProvider' && !AUDIO_PROVIDERS.includes(value)) continue;
      if (key === 'audioInferMode' && !AUDIO_INFER_MODES.includes(value)) continue;
      if (key === 'imageSize' && !IMAGE_SIZES.includes(value)) continue;
      if (key === 'volcResourceId' && !VOLC_RESOURCE_IDS.includes(value)) continue;
      if (key === 'volcFormat' && !VOLC_FORMATS.includes(value)) continue;
      data[key] = value;
    }
  }
  for (const key of CLEARABLE_FIELDS) {
    if (typeof raw[key] === 'string') {
      data[key] = raw[key].trim();
    }
  }
  for (const [key, [min, max]] of Object.entries(SETTING_LIMITS)) {
    if (raw[key] === undefined || raw[key] === null || raw[key] === '') continue;
    const value = Number(raw[key]);
    if (Number.isInteger(value)) data[key] = Math.max(min, Math.min(max, value));
  }
  for (const [key, [min, max]] of Object.entries(VOLC_INT_LIMITS)) {
    if (raw[key] === undefined || raw[key] === null || raw[key] === '') continue;
    const value = Number(raw[key]);
    if (Number.isInteger(value)) data[key] = Math.max(min, Math.min(max, value));
  }
  if (raw.volcSampleRate !== undefined && raw.volcSampleRate !== null && raw.volcSampleRate !== '') {
    const sampleRate = Number(raw.volcSampleRate);
    if (VOLC_SAMPLE_RATES.includes(sampleRate)) data.volcSampleRate = sampleRate;
  }
  if (raw.volcBitRate !== undefined && raw.volcBitRate !== null && raw.volcBitRate !== '') {
    const bitRate = Number(raw.volcBitRate);
    if (VOLC_BIT_RATES.includes(bitRate)) data.volcBitRate = bitRate;
  }
  if (Array.isArray(raw.volcVoices)) {
    data.volcVoices = normalizeVolcVoices(raw.volcVoices);
  }
  return data;
}

export class Settings {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'settings.json');
    this.data = this.#load();
  }

  #load() {
    return readJsonSafe(this.file, {}, normalize);
  }

  patch(values) {
    Object.assign(this.data, normalize(values));
    fs.mkdirSync(this.dir, { recursive: true });
    writeJsonAtomic(this.file, this.data);
    return this.data;
  }
}

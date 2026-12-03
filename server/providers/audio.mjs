import { createIndexTTSProvider } from './indextts.mjs';
import { createVolcengineTTSProvider } from './volcengine-tts.mjs';

export const AUDIO_PROVIDERS = ['indextts', 'volcengine'];

export const AUDIO_PROVIDER_LABELS = {
  indextts: 'IndexTTS',
  volcengine: '豆包语音',
};

export function createAudioProvider(config, name = 'indextts') {
  if (name === 'indextts') return createIndexTTSProvider(config);
  if (name === 'volcengine') return createVolcengineTTSProvider(config);
  throw new Error(`未知的 AUDIO_PROVIDER: ${name}（可选 indextts / volcengine）`);
}

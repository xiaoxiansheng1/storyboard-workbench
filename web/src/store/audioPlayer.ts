import { readStoredJson, writeStoredJson } from '../utils/storage';
import type { SliceCreator } from './base';

export type AudioPlayMode = 'sequence' | 'loopOne';

const MODE_KEY = 'sb.audioPlayer.mode';
const VOLUME_KEY = 'sb.audioPlayer.volume';

function readMode(): AudioPlayMode {
  return readStoredJson<AudioPlayMode>('local', MODE_KEY) === 'loopOne' ? 'loopOne' : 'sequence';
}

function readVolume(): number {
  const value = readStoredJson<number>('local', VOLUME_KEY);
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1;
  return Math.min(1, Math.max(0, value));
}

export interface AudioPlayerSlice {
  /** 当前载入底部播放器的音频节点 id */
  audioCurrentId: string | null;
  /** 是否处于播放态（底部播放器里的唯一 <audio> 依此驱动） */
  audioPlaying: boolean;
  /** 播放模式：顺序播放 / 单曲循环 */
  audioMode: AudioPlayMode;
  /** 当前这条已播放到的秒数 */
  audioProgress: number;
  audioVolume: number;
  audioMuted: boolean;

  playAudioNode: (nodeId: string) => void;
  toggleAudioPlay: () => void;
  setAudioPlaying: (playing: boolean) => void;
  setAudioCurrentId: (nodeId: string | null) => void;
  setAudioProgress: (seconds: number) => void;
  setAudioMode: (mode: AudioPlayMode) => void;
  toggleAudioMode: () => void;
  setAudioVolume: (volume: number) => void;
  setAudioMuted: (muted: boolean) => void;
  /** 停止并收起播放器 */
  closeAudioPlayer: () => void;
}

export const createAudioPlayerSlice: SliceCreator<AudioPlayerSlice> = (set, get) => ({
  audioCurrentId: null,
  audioPlaying: false,
  audioMode: readMode(),
  audioProgress: 0,
  audioVolume: readVolume(),
  audioMuted: false,

  playAudioNode: (nodeId) => {
    if (!nodeId) return;
    get().setAudioPlayerOpen(true);
    if (get().audioCurrentId === nodeId) {
      set({ audioPlaying: true });
      return;
    }
    set({ audioCurrentId: nodeId, audioPlaying: true, audioProgress: 0 });
  },

  toggleAudioPlay: () => {
    if (!get().audioCurrentId) return;
    const next = !get().audioPlaying;
    // 恢复播放时确保播放器处于打开态，避免引擎已卸载时只翻标志位而无声
    if (next) get().setAudioPlayerOpen(true);
    set({ audioPlaying: next });
  },

  setAudioPlaying: (playing) => set({ audioPlaying: playing }),
  setAudioCurrentId: (nodeId) => set({ audioCurrentId: nodeId, audioProgress: 0 }),
  setAudioProgress: (seconds) => set({ audioProgress: Math.max(0, seconds) }),

  setAudioMode: (mode) => {
    set({ audioMode: mode });
    writeStoredJson('local', MODE_KEY, mode);
  },

  toggleAudioMode: () => {
    const next: AudioPlayMode = get().audioMode === 'loopOne' ? 'sequence' : 'loopOne';
    get().setAudioMode(next);
  },

  setAudioVolume: (volume) => {
    const clamped = Math.min(1, Math.max(0, volume));
    set({ audioVolume: clamped, audioMuted: clamped === 0 ? get().audioMuted : false });
    writeStoredJson('local', VOLUME_KEY, clamped);
  },

  setAudioMuted: (muted) => set({ audioMuted: muted }),

  closeAudioPlayer: () => {
    // 保留 currentId，让退场动画期间播放器仍有内容可渲染
    get().setAudioPlayerOpen(false);
    set({ audioPlaying: false });
  },
});

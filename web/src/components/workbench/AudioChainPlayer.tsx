import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ListMusic,
  Pause,
  Play,
  Repeat1,
  SkipBack,
  SkipForward,
  Volume2,
  X,
} from 'lucide-react';
import type { Edge, Node } from '@xyflow/react';
import { useWorkbench } from '../../store';
import type { AudioData, WorkbenchNodeData } from '../../types';
import { Slider } from '../common/Slider';
import { clock, pad } from '../../utils/format';

interface PlayableItem {
  id: string;
  no: number;
  text: string;
  url: string;
  durationSec: number;
  /** 生成中的占位条目：尚无候选音频，播到这里先等待就绪 */
  pending: boolean;
}

export function buildOrderedPlaylist(
  nodes: Node<WorkbenchNodeData>[],
  edges: Edge[],
): PlayableItem[] {
  const audioNodes = nodes.filter((node): node is Node<AudioData> => node.type === 'audio');
  const byNo = (a: Node<AudioData>, b: Node<AudioData>) =>
    (Number(a.data.no) || 0) - (Number(b.data.no) || 0) ||
    String(a.id).localeCompare(String(b.id));

  const byId = new Map(audioNodes.map((node) => [node.id, node]));
  const next = new Map<string, string>();
  const incoming = new Set<string>();

  for (const edge of edges) {
    if (!byId.has(edge.source) || !byId.has(edge.target)) continue;
    if (edge.source === edge.target || next.has(edge.source) || incoming.has(edge.target)) {
      continue;
    }
    next.set(edge.source, edge.target);
    incoming.add(edge.target);
  }

  const ordered: Node<AudioData>[] = [];
  const seen = new Set<string>();
  const walk = (start: Node<AudioData>) => {
    let cursor: Node<AudioData> | undefined = start;
    while (cursor && !seen.has(cursor.id)) {
      seen.add(cursor.id);
      ordered.push(cursor);
      const nextId = next.get(cursor.id);
      cursor = nextId ? byId.get(nextId) : undefined;
    }
  };

  audioNodes.filter((node) => !incoming.has(node.id)).sort(byNo).forEach(walk);
  audioNodes.filter((node) => !seen.has(node.id)).sort(byNo).forEach(walk);

  const playable: PlayableItem[] = [];
  for (const node of ordered) {
    const run = node.data.run;
    const candidates = run?.candidates || [];
    const candidate =
      candidates.find((item) => item.id === run.selectedId) || candidates[candidates.length - 1];
    if (candidate?.url) {
      playable.push({
        id: node.id,
        no: node.data.no,
        text: node.data.text,
        url: candidate.url,
        durationSec: Number(candidate.durationSec) || 0,
        pending: false,
      });
    } else if (run?.status === 'queued' || run?.status === 'running') {
      // 生成中的节点先占位，避免连播在链尾提前停止而漏掉刚生成的音频
      playable.push({
        id: node.id,
        no: node.data.no,
        text: node.data.text,
        url: '',
        durationSec: 0,
        pending: true,
      });
    }
  }
  return playable;
}

export function AudioChainPlayer() {
  const open = useWorkbench((s) => s.audioPlayerOpen);
  const nodes = useWorkbench((s) => s.nodes);
  const edges = useWorkbench((s) => s.edges);
  const selectedId = useWorkbench((s) => s.selectedId);
  const focusNode = useWorkbench((s) => s.focusNode);

  const currentId = useWorkbench((s) => s.audioCurrentId);
  const playing = useWorkbench((s) => s.audioPlaying);
  const mode = useWorkbench((s) => s.audioMode);
  const progress = useWorkbench((s) => s.audioProgress);
  const volume = useWorkbench((s) => s.audioVolume);
  const muted = useWorkbench((s) => s.audioMuted);
  const setAudioPlaying = useWorkbench((s) => s.setAudioPlaying);
  const setAudioCurrentId = useWorkbench((s) => s.setAudioCurrentId);
  const setAudioProgress = useWorkbench((s) => s.setAudioProgress);
  const toggleAudioMode = useWorkbench((s) => s.toggleAudioMode);
  const closeAudioPlayer = useWorkbench((s) => s.closeAudioPlayer);

  const audioRef = useRef<HTMLAudioElement>(null);
  const [mounted, setMounted] = useState(open);
  const [phase, setPhase] = useState<'enter' | 'leave'>('enter');
  // 音频元数据加载后的真实时长（秒）；优先于存储的 durationSec，避免元数据缺失/偏差导致进度条失真
  const [realDuration, setRealDuration] = useState(0);

  const playlist = useMemo(() => buildOrderedPlaylist(nodes, edges), [nodes, edges]);
  const totalDuration = useMemo(
    () => playlist.reduce((sum, item) => sum + item.durationSec, 0),
    [playlist],
  );

  const index = currentId ? playlist.findIndex((item) => item.id === currentId) : -1;
  const current = index >= 0 ? playlist[index] : null;
  const elapsedBefore = useMemo(
    () => playlist.slice(0, Math.max(0, index)).reduce((sum, item) => sum + item.durationSec, 0),
    [playlist, index],
  );

  // 播放/暂停由 store 的 playing 统一驱动，节点卡片和检查器也只改这个标志
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !current) return;
    // 生成中的占位条目：保持播放态等待其候选就绪（url 由空变有时会自动重跑本 effect）
    if (!current.url) return;
    if (open && playing) {
      void audio.play().catch(() => setAudioPlaying(false));
    } else {
      audio.pause();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, playing, current?.url, setAudioPlaying, mounted]);

  // 音量同步到底部唯一 <audio>
  useEffect(() => {
    const audio = audioRef.current;
    if (audio) audio.volume = muted ? 0 : volume;
  }, [muted, volume, current?.url]);

  // 切换音频时重置真实时长，回到存储值兼底
  useEffect(() => {
    setRealDuration(0);
  }, [current?.url]);

  // 播放列表被清空时自动收起播放器
  useEffect(() => {
    if (open && !playlist.length) closeAudioPlayer();
  }, [open, playlist.length, closeAudioPlayer]);

  // currentId 失效时回退到选中节点或第一条，避免停在空白
  useEffect(() => {
    if (!open || !playlist.length) return;
    if (currentId && playlist.some((item) => item.id === currentId)) return;
    const fallback =
      (selectedId && playlist.find((item) => item.id === selectedId)) || playlist[0];
    setAudioCurrentId(fallback.id);
  }, [open, playlist, currentId, selectedId, setAudioCurrentId]);

  // open 切换时驱动入场/出场动画：关闭后等动画播完再卸载
  useEffect(() => {
    if (open) {
      setMounted(true);
      setPhase('enter');
      return;
    }
    setPhase('leave');
    const timer = setTimeout(() => setMounted(false), 200);
    return () => clearTimeout(timer);
  }, [open]);

  if (!mounted || !current) return null;

  const duration = realDuration || current.durationSec || 0;
  const overallTime = Math.min(totalDuration, elapsedBefore + progress);

  const go = (nextIndex: number) => {
    if (nextIndex < 0 || nextIndex >= playlist.length) return;
    setAudioCurrentId(playlist[nextIndex].id);
    if (!playing) setAudioPlaying(true);
  };

  const seek = (nextSec: number) => {
    const audio = audioRef.current;
    const clamped = Math.max(0, Math.min(duration, nextSec));
    if (audio) audio.currentTime = clamped;
    setAudioProgress(clamped);
  };

  const handleEnded = () => {
    const audio = audioRef.current;
    if (mode === 'loopOne') {
      if (audio) {
        audio.currentTime = 0;
        setAudioProgress(0);
        void audio.play().catch(() => setAudioPlaying(false));
      }
      return;
    }
    if (index < playlist.length - 1) {
      setAudioCurrentId(playlist[index + 1].id);
      // 上一条结束会先触发 pause 把 playing 置 false，这里显式恢复以保证顺序连播
      setAudioPlaying(true);
    } else {
      setAudioPlaying(false);
      setAudioProgress(0);
      if (audio) audio.currentTime = 0;
    }
  };

  return (
    <div
      className={`chain-player ${selectedId ? 'with-inspector' : ''} ${
        phase === 'leave' ? 'is-leaving' : 'is-entering'
      }`}
      role="region"
      aria-label="音频播放器"
    >
      <div className="chain-player-controls">
        <button
          type="button"
          className="chain-player-btn"
          disabled={index <= 0}
          onClick={() => go(index - 1)}
          title="上一条音频"
          aria-label="上一条音频"
        >
          <SkipBack size={13} />
        </button>
        <button
          type="button"
          className="chain-player-play"
          onClick={() => (playing ? setAudioPlaying(false) : setAudioPlaying(true))}
          title={playing ? '暂停' : '播放'}
          aria-label={playing ? '暂停' : '播放'}
        >
          {playing ? <Pause size={13} /> : <Play size={13} />}
        </button>
        <button
          type="button"
          className="chain-player-btn"
          disabled={index >= playlist.length - 1}
          onClick={() => go(index + 1)}
          title="下一条音频"
          aria-label="下一条音频"
        >
          <SkipForward size={13} />
        </button>
      </div>

      <div className="chain-player-body">
        <div className="chain-player-top">
          <button
            type="button"
            className="chain-player-tag"
            onClick={() => focusNode(current.id)}
            title="定位并选中当前音频节点"
          >
            <Volume2 size={11} />
            <span>音频 {pad(current.no)}</span>
            <span className="chain-player-idx">
              {index + 1}/{playlist.length}
            </span>
          </button>
          <span className="chain-player-text" title={current.text}>
            {current.text}
          </span>
          <span className="chain-player-time" title="当前总进度 / 总时长">
            {current.pending ? '生成中…' : `${clock(overallTime)} / ${clock(totalDuration)}`}
          </span>
        </div>

        <Slider
          className="chain-player-slider"
          label="当前片段进度"
          value={progress}
          min={0}
          max={Math.max(0.01, duration)}
          step={0.05}
          keyStep={1}
          formatValue={(value) => `${clock(value)} / ${clock(duration)}`}
          onChange={seek}
        />
      </div>

      <div className="chain-player-actions">
        <button
          type="button"
          className={`chain-player-btn ${mode === 'loopOne' ? 'on' : ''}`}
          onClick={toggleAudioMode}
          title={mode === 'loopOne' ? '单曲循环（点击切换为顺序播放）' : '顺序播放（点击切换为单曲循环）'}
          aria-label={mode === 'loopOne' ? '单曲循环' : '顺序播放'}
        >
          {mode === 'loopOne' ? <Repeat1 size={13} /> : <ListMusic size={13} />}
        </button>
        <button
          type="button"
          className="chain-player-btn"
          onClick={closeAudioPlayer}
          title="关闭播放器"
          aria-label="关闭播放器"
        >
          <X size={13} />
        </button>
      </div>

      <audio
        ref={audioRef}
        // 占位条目没有 url：给空串会让浏览器去请求当前页面，这里必须给 undefined
        src={current.url || undefined}
        preload="auto"
        onPlay={() => {
          // 占位等待期间（url 为空）冻结播放意图，避免资源重载触发的 pause 抹掉 playing
          if (current.url) setAudioPlaying(true);
        }}
        onPause={() => {
          if (current.url) setAudioPlaying(false);
        }}
        onTimeUpdate={(event) => setAudioProgress(event.currentTarget.currentTime)}
        onLoadedMetadata={(event) => {
          const el = event.currentTarget;
          el.volume = muted ? 0 : volume;
          const next = Number(el.duration);
          if (Number.isFinite(next) && next > 0 && next !== realDuration) setRealDuration(next);
        }}
        onEnded={handleEnded}
      />
    </div>
  );
}

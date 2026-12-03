import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Crosshair,
  Pause,
  Play,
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
}

function buildOrderedPlaylist(
  nodes: Node<WorkbenchNodeData>[],
  edges: Edge[],
): PlayableItem[] {
  const audioNodes = nodes.filter(
    (node): node is Node<AudioData> => node.type === 'audio',
  );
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
      candidates.find((item) => item.id === run.selectedId) ||
      candidates[candidates.length - 1];
    if (!candidate?.url) continue;
    playable.push({
      id: node.id,
      no: node.data.no,
      text: node.data.text,
      url: candidate.url,
      durationSec: Number(candidate.durationSec) || 0,
    });
  }
  return playable;
}

export function AudioChainPlayer() {
  const open = useWorkbench((s) => s.audioPlayerOpen);
  const setOpen = useWorkbench((s) => s.setAudioPlayerOpen);
  const nodes = useWorkbench((s) => s.nodes);
  const edges = useWorkbench((s) => s.edges);
  const selectedId = useWorkbench((s) => s.selectedId);
  const focusNode = useWorkbench((s) => s.focusNode);

  const playlist = useMemo(() => buildOrderedPlaylist(nodes, edges), [nodes, edges]);
  const totalDuration = useMemo(
    () => playlist.reduce((sum, item) => sum + item.durationSec, 0),
    [playlist],
  );

  const audioRef = useRef<HTMLAudioElement>(null);
  const shouldPlayRef = useRef(false);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [followCanvas, setFollowCanvas] = useState(false);

  // 打开时从当前选中的音频节点或第一条开始自动连播
  useEffect(() => {
    if (!open) {
      shouldPlayRef.current = false;
      setPlaying(false);
      setCurrentTime(0);
      return;
    }
    if (!playlist.length) {
      setOpen(false);
      return;
    }
    let startIdx = selectedId
      ? playlist.findIndex((item) => item.id === selectedId)
      : -1;
    if (startIdx < 0) {
      const selectedIds = new Set(
        nodes.filter((node) => node.selected && node.type === 'audio').map((node) => node.id),
      );
      if (selectedIds.size) {
        startIdx = playlist.findIndex((item) => selectedIds.has(item.id));
      }
    }
    setIndex(startIdx >= 0 ? startIdx : 0);
    setCurrentTime(0);
    shouldPlayRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // 播放列表变化时夹紧索引，列表清空则自动关闭
  useEffect(() => {
    if (!open) return;
    if (!playlist.length) {
      setOpen(false);
      return;
    }
    if (index >= playlist.length) {
      setIndex(playlist.length - 1);
    }
  }, [open, playlist.length, index, setOpen]);

  const current = playlist[index] || null;
  const elapsedBefore = useMemo(
    () => playlist.slice(0, index).reduce((sum, item) => sum + item.durationSec, 0),
    [playlist, index],
  );

  // 切换曲目后若处于播放态则自动衔接播放
  useEffect(() => {
    if (!open || !current) return;
    setCurrentTime(0);
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = 0;
    if (shouldPlayRef.current) {
      void audio.play().catch(() => {
        shouldPlayRef.current = false;
        setPlaying(false);
      });
    }
    if (followCanvas) {
      focusNode(current.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, current?.id, current?.url]);

  if (!open || !current) return null;

  const duration = current.durationSec || audioRef.current?.duration || 0;
  const overallTime = Math.min(totalDuration, elapsedBefore + currentTime);

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      shouldPlayRef.current = true;
      void audio.play().catch(() => {
        shouldPlayRef.current = false;
        setPlaying(false);
      });
    } else {
      shouldPlayRef.current = false;
      audio.pause();
    }
  };

  const go = (nextIndex: number) => {
    if (nextIndex < 0 || nextIndex >= playlist.length) return;
    setIndex(nextIndex);
  };

  const seek = (nextSec: number) => {
    const audio = audioRef.current;
    if (!audio || !(duration > 0)) return;
    const clamped = Math.max(0, Math.min(duration, nextSec));
    audio.currentTime = clamped;
    setCurrentTime(clamped);
  };

  return (
    <div
      className={`chain-player ${selectedId ? 'with-inspector' : ''}`}
      role="region"
      aria-label="音频链连续试听"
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
          onClick={togglePlay}
          title={playing ? '暂停' : '继续连播'}
          aria-label={playing ? '暂停' : '继续连播'}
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
            {clock(overallTime)} / {clock(totalDuration)}
          </span>
        </div>

        <Slider
          className="chain-player-slider"
          label="当前片段进度"
          value={currentTime}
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
          className={`chain-player-btn ${followCanvas ? 'on' : ''}`}
          onClick={() => setFollowCanvas((v) => !v)}
          title={followCanvas ? '已开启画布自动跟随定位' : '开启画布自动跟随定位'}
          aria-label="画布跟随定位"
          aria-pressed={followCanvas}
        >
          <Crosshair size={13} />
        </button>
        <button
          type="button"
          className="chain-player-btn"
          onClick={() => setOpen(false)}
          title="关闭连播"
          aria-label="关闭连播"
        >
          <X size={13} />
        </button>
      </div>

      <audio
        ref={audioRef}
        src={current.url}
        preload="auto"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
        onEnded={() => {
          if (index < playlist.length - 1) {
            shouldPlayRef.current = true;
            setIndex((prev) => prev + 1);
          } else {
            shouldPlayRef.current = false;
            setPlaying(false);
            setCurrentTime(0);
            if (audioRef.current) audioRef.current.currentTime = 0;
          }
        }}
      />
    </div>
  );
}

import { memo } from 'react';
import type { Node, NodeProps } from '@xyflow/react';
import { Handle, Position } from '@xyflow/react';
import { useShallow } from 'zustand/react/shallow';
import { AudioLines, Pause, Play } from 'lucide-react';
import { useWorkbench } from '../../store';
import type { AudioData } from '../../types';
import { useWaveform } from '../../audioWave';
import { clock, pad } from '../../utils/format';

const BAR_COUNT = 36;

function AudioNodeView({ id, data, selected }: NodeProps<Node<AudioData>>) {
  const projectId = useWorkbench((s) => s.projectId);
  const currentId = useWorkbench((s) => s.audioCurrentId);
  const globalPlaying = useWorkbench((s) => s.audioPlaying);
  const playAudioNode = useWorkbench((s) => s.playAudioNode);
  const toggleAudioPlay = useWorkbench((s) => s.toggleAudioPlay);
  // 只订阅本节点的连线状态：订阅整个 edges 数组会让任意一次连线都重渲染所有音频节点
  const linked = useWorkbench(
    useShallow((s) => {
      let incoming = false;
      let outgoing = false;
      for (const edge of s.edges) {
        if ((edge.data as { kind?: string } | undefined)?.kind !== 'audio') continue;
        if (edge.target === id) incoming = true;
        if (edge.source === id) outgoing = true;
      }
      return { incoming, outgoing };
    }),
  );
  const hasIncoming = linked.incoming;
  const hasOutgoing = linked.outgoing;
  const run = data.run;
  const busy = run.status === 'queued' || run.status === 'running';
  const candidate =
    run.candidates.find((item) => item.id === run.selectedId) ||
    run.candidates[run.candidates.length - 1] ||
    null;
  const stale = Boolean(candidate) && !busy && run.textHash !== data.textHash;
  const failed = run.status === 'error';

  const duration = candidate?.durationSec || 0;
  const bars = useWaveform(candidate, projectId, id, BAR_COUNT, data.textHash || data.text);

  const isCurrent = currentId === id;
  const playing = isCurrent && globalPlaying;

  const toggle = () => {
    if (!candidate) return;
    if (isCurrent) toggleAudioPlay();
    else playAudioNode(id);
  };

  let badge = '';
  if (failed) badge = '生成失败';
  else if (stale) badge = '文本已改';
  else if (!candidate && !busy) badge = '未生成';

  const tone = failed ? 'is-error' : busy ? 'is-running' : stale ? 'is-stale' : '';

  return (
    <div
      className={`audio-node ${selected ? 'is-selected' : ''} ${tone} ${playing ? 'is-playing' : ''}`}
    >
      <Handle
        type="target"
        position={Position.Left}
        className={`port ${hasIncoming ? 'is-locked' : ''}`}
        isConnectable={!hasIncoming}
      />
      <div className="node-card audio-card">
        <header className="audio-head">
          <span className="audio-no">音频 {pad(data.no)}</span>
          {badge && (
            <span
              className={`audio-badge ${failed ? 'error' : stale || !candidate ? 'warn' : ''}`}
              title={failed ? run.error || '生成失败' : undefined}
            >
              {badge}
            </span>
          )}
          <span className="audio-head-meta">
            {busy ? (run.status === 'queued' ? '排队中' : '生成中') : `${duration.toFixed(2)}s`}
          </span>
        </header>

        <div className="audio-body">
          <button
            type="button"
            className={`audio-play nodrag ${candidate ? '' : 'is-empty'}`}
            disabled={!candidate || busy}
            onClick={toggle}
            title={playing ? '暂停' : '播放'}
            aria-label={playing ? '暂停' : '播放'}
          >
            {busy ? (
              <span className="spinner tiny" />
            ) : playing ? (
              <Pause size={13} />
            ) : candidate ? (
              <Play size={13} />
            ) : (
              <AudioLines size={13} />
            )}
          </button>

          <div className={`audio-track ${candidate ? '' : 'is-empty'}`}>
            <span className="audio-wave audio-wave-base" aria-hidden="true">
              {bars.map((height, index) => (
                <i key={index} style={{ height: `${height}%` }} />
              ))}
            </span>
            {busy && <span className="audio-scan" aria-hidden="true" />}
          </div>

          <span className="audio-time">
            {candidate ? `${clock(0)} / ${clock(duration)}` : clock(0)}
          </span>
        </div>

        <div className="audio-text" title={data.text}>
          {data.text}
        </div>
      </div>
      <Handle
        type="source"
        position={Position.Right}
        className={`port ${hasOutgoing ? 'is-locked' : ''}`}
        isConnectable={!hasOutgoing}
      />
    </div>
  );
}

// 忽略位置类 props，拖动多选时不重渲染波形与播放器
export const AudioNode = memo(
  AudioNodeView,
  (a, b) => a.data === b.data && a.selected === b.selected,
);

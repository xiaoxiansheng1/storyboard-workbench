import { useEffect, useRef, useState } from 'react';
import { useWorkbench } from '../../store';
import type { AudioData } from '../../types';
import {
  ChevronRight,
  Download,
  Pause,
  Play,
  RefreshCw,
  Volume2,
  VolumeX,
  WandSparkles,
  X,
} from 'lucide-react';
import { Button } from '../common/Button';
import { Slider } from '../common/Slider';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/collapsible';
import { Textarea } from '../ui/textarea';
import { useWaveform } from '../../audioWave';
import { clock, pad } from '../../utils/format';

const BAR_COUNT = 52;

export function AudioInspector({ node }: { node: { id: string; data: AudioData } }) {
  const data = node.data;
  const run = data.run;
  const config = useWorkbench((s) => s.project?.config);
  const projectId = useWorkbench((s) => s.projectId);
  const selectNode = useWorkbench((s) => s.selectNode);
  const setSettingsOpen = useWorkbench((s) => s.setSettingsOpen);
  const patchAudioNode = useWorkbench((s) => s.patchAudioNode);
  const generateAudio = useWorkbench((s) => s.generateAudio);
  const selectAudioCandidate = useWorkbench((s) => s.selectAudioCandidate);

  const currentId = useWorkbench((s) => s.audioCurrentId);
  const globalPlaying = useWorkbench((s) => s.audioPlaying);
  const audioProgress = useWorkbench((s) => s.audioProgress);
  const volume = useWorkbench((s) => s.audioVolume);
  const muted = useWorkbench((s) => s.audioMuted);
  const playAudioNode = useWorkbench((s) => s.playAudioNode);
  const toggleAudioPlay = useWorkbench((s) => s.toggleAudioPlay);
  const setAudioVolume = useWorkbench((s) => s.setAudioVolume);
  const setAudioMuted = useWorkbench((s) => s.setAudioMuted);

  const [text, setText] = useState(data.text);
  const [saving, setSaving] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [candidatesOpen, setCandidatesOpen] = useState(run.candidates.length > 1);
  // 失焦自动保存和点「生成音频」可能同时触发，用 ref 复用同一次保存，避免重复提交或互相打断
  const pendingSave = useRef<Promise<boolean> | null>(null);

  const isCurrent = currentId === node.id;
  const playing = isCurrent && globalPlaying;

  const busy = run.status === 'queued' || run.status === 'running';
  const candidate =
    run.candidates.find((item) => item.id === run.selectedId) ||
    run.candidates[run.candidates.length - 1] ||
    null;
  const stale = Boolean(candidate) && run.textHash !== data.textHash;
  const duration = candidate?.durationSec || 0;
  const dirty = text.trim() !== data.text;
  // 文本多时多展几行：按每行约 22 字估算，最多 14 行后改为内部滚动
  const textRows = Math.min(14, Math.max(5, Math.ceil(text.length / 22)));

  const audioProvider = config?.audio.provider || 'indextts';
  const volcConfig = config?.audio.volc;
  // 节点不再提供音色/语音指令覆盖，直接按全局配置判断能不能生成
  const effectiveSpeaker = (data.speaker?.trim() || volcConfig?.speaker || '').trim();
  const voiceMissing = audioProvider === 'indextts' && config?.audio.hasVoice === false;
  const volcKeyMissing = audioProvider === 'volcengine' && volcConfig?.hasKey === false;
  const volcSpeakerMissing =
    audioProvider === 'volcengine' && !volcKeyMissing && !effectiveSpeaker;
  const notReady = voiceMissing || volcKeyMissing || volcSpeakerMissing;
  const working = busy || submitting;

  const bars = useWaveform(candidate, projectId, node.id, BAR_COUNT, data.textHash || data.text);

  useEffect(() => {
    setText(data.text);
  }, [node.id, data.text]);

  const hasManyCandidates = run.candidates.length > 1;
  useEffect(() => {
    setCandidatesOpen(hasManyCandidates);
  }, [node.id, hasManyCandidates]);

  useEffect(() => {
    if (busy) setSubmitting(false);
  }, [busy]);

  const providerDisplay = (provider?: string) =>
    provider === 'volcengine'
      ? '豆包语音'
      : provider === 'indextts'
        ? 'IndexTTS'
        : provider || '';

  const statusText = busy
    ? run.status === 'queued'
      ? '排队中…'
      : '正在合成语音…'
    : run.status === 'error'
      ? run.error || '生成失败'
      : stale
        ? '文本已修改，当前音频是旧版'
        : candidate
          ? `已生成 · ${providerDisplay(candidate.provider)}`
          : voiceMissing
            ? '未配置参考音色'
            : volcKeyMissing
              ? '未配置豆包 API Key'
              : volcSpeakerMissing
                ? '未配置音色 ID'
                : '未生成';

  const toggle = () => {
    if (!candidate) return;
    if (isCurrent) toggleAudioPlay();
    else playAudioNode(node.id);
  };

  const save = async () => {
    if (pendingSave.current) return pendingSave.current;
    if (!dirty || !text.trim()) return false;
    const task = (async () => {
      setSaving(true);
      try {
        // 只提交文本：音色与语音指令不再有节点级覆盖，交给全局配置
        const ok = await patchAudioNode(node.id, { text: text.trim() });
        if (!ok) setText(data.text);
        return ok;
      } finally {
        setSaving(false);
      }
    })();
    pendingSave.current = task;
    try {
      return await task;
    } finally {
      pendingSave.current = null;
    }
  };

  const generate = async () => {
    if (working || notReady || !text.trim()) return;
    setSubmitting(true);
    try {
      if (dirty) {
        const ok = await save();
        if (!ok) return;
      }
      await generateAudio(node.id, Boolean(candidate) || stale);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <aside className="inspector audio-inspector">
      <header className="inspector-head">
        <div className="inspector-head-main">
          <span className="inspector-no">{pad(data.no)}</span>
          <span className="anchor-tag audio-tag">
            <Volume2 size={10} />
            音频
          </span>
          <span className="inspector-dur">{duration.toFixed(2)}s</span>
          <span
            className={`inspector-inline ${run.status === 'error' ? 'is-error' : ''}`}
            title={statusText}
          >
            {statusText}
          </span>
        </div>
        <Button variant="icon" type="button" onClick={() => selectNode(null)} title="关闭">
          <X size={15} />
        </Button>
      </header>

      <div className="inspector-scroll">
        <section className="audio-hero">
          <div className={`audio-hero-wave ${candidate ? '' : 'is-empty'}`}>
            <span className="audio-wave audio-wave-base" aria-hidden="true">
              {bars.map((height, index) => (
                <i key={index} style={{ height: `${height}%` }} />
              ))}
            </span>
            {busy && <span className="audio-scan" aria-hidden="true" />}
          </div>

          <div className="audio-hero-bar">
            <div className="audio-hero-volume">
              <button
                type="button"
                className="audio-hero-volbtn"
                onClick={() => setAudioMuted(!muted)}
                title={muted ? '取消静音' : '静音'}
                aria-label={muted ? '取消静音' : '静音'}
              >
                {muted || volume === 0 ? <VolumeX size={14} /> : <Volume2 size={14} />}
              </button>
              <Slider
                className="audio-hero-slider"
                label="音量"
                value={volume}
                min={0}
                max={1}
                step={0.01}
                keyStep={0.05}
                formatValue={(next) => `${Math.round(next * 100)}%`}
                onChange={(next) => {
                  setAudioVolume(next);
                  if (next > 0) setAudioMuted(false);
                }}
              />
            </div>

            <div className="audio-hero-transport">
              <span className="audio-hero-time">{clock(isCurrent ? audioProgress : 0)}</span>
              <button
                type="button"
                className="audio-play audio-play-lg"
                disabled={!candidate || busy}
                onClick={toggle}
                title={playing ? '暂停' : '播放'}
                aria-label={playing ? '暂停' : '播放'}
              >
                {busy ? (
                  <span className="spinner tiny" />
                ) : playing ? (
                  <Pause size={15} />
                ) : (
                  <Play size={15} />
                )}
              </button>
              <span className="audio-hero-total">{clock(duration)}</span>
            </div>

            <div className="audio-hero-actions">
              {candidate && (
                <a
                  className="audio-hero-download"
                  href={candidate.url}
                  download={candidate.filename || undefined}
                  title="下载当前音频"
                  aria-label="下载当前音频"
                >
                  <Download size={14} />
                </a>
              )}
            </div>
          </div>
        </section>

        <div className="deck">
          <Button
            type="button"
            block
            className="audio-generate-btn"
            disabled={working || notReady || !text.trim()}
            aria-busy={working}
            onClick={() => void generate()}
          >
            {working ? (
              <span className="spinner tiny" />
            ) : candidate ? (
              <RefreshCw size={13} />
            ) : (
              <WandSparkles size={13} />
            )}
            {busy
              ? run.status === 'queued'
                ? '排队中…'
                : '生成中…'
              : submitting
                ? '正在提交…'
                : candidate
                  ? '重新生成音频'
                  : '生成音频'}
          </Button>
          {voiceMissing ? (
            <div className="deck-hint">
              还没有参考音色，
              <Button type="button" className="link-mini" onClick={() => setSettingsOpen(true)}>
                去系统设置
              </Button>
            </div>
          ) : volcKeyMissing ? (
            <div className="deck-hint">
              未配置豆包语音 API Key，
              <Button type="button" className="link-mini" onClick={() => setSettingsOpen(true)}>
                去系统设置
              </Button>
            </div>
          ) : volcSpeakerMissing ? (
            <div className="deck-hint">
              未配置音色 ID，
              <Button type="button" className="link-mini" onClick={() => setSettingsOpen(true)}>
                去系统设置
              </Button>
            </div>
          ) : (
            run.status === 'error' && <div className="deck-error">{run.error}</div>
          )}
        </div>

        <section className="audio-block">
          <div className="audio-block-head">
            <span className="eyebrow">配音文本</span>
            {saving && <span className="audio-save-hint">保存中…</span>}
            <span className="audio-char-count">{text.length} 字</span>
          </div>
          <Textarea
            className="audio-text-area"
            rows={textRows}
            spellCheck={false}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onBlur={() => void save()}
          />
        </section>

        {run.candidates.length > 0 && (
          <Collapsible
            className="audio-block"
            open={candidatesOpen}
            onOpenChange={setCandidatesOpen}
          >
            <CollapsibleTrigger className="audio-block-head audio-block-trigger">
              <span className="eyebrow">候选音频</span>
              <span className="audio-char-count">{run.candidates.length} 条</span>
              <span className="chev">
                <ChevronRight size={14} />
              </span>
            </CollapsibleTrigger>
            <CollapsibleContent className="audio-block-content">
              <div className="audio-block-body audio-candidates">
                {run.candidates.map((item) => {
                  const selected = item.id === run.selectedId;
                  const rowPlaying = selected && playing;
                  return (
                    <div key={item.id} className={`audio-candidate ${selected ? 'on' : ''}`}>
                      <button
                        type="button"
                        className="audio-candidate-play"
                        onClick={() => {
                          if (selected) {
                            toggle();
                            return;
                          }
                          void selectAudioCandidate(node.id, item.id).then(() =>
                            playAudioNode(node.id),
                          );
                        }}
                        title={rowPlaying ? '暂停' : '播放这条候选'}
                        aria-label={rowPlaying ? '暂停' : '播放这条候选'}
                      >
                        {rowPlaying ? <Pause size={11} /> : <Play size={11} />}
                      </button>
                      <button
                        type="button"
                        className="audio-candidate-main"
                        onClick={() => void selectAudioCandidate(node.id, item.id)}
                      >
                        <span className="audio-candidate-duration">
                          {item.durationSec.toFixed(2)}s
                        </span>
                        <span className="audio-candidate-meta">
                          {new Date(item.createdAt).toLocaleTimeString('zh-CN', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                        {selected && <span className="audio-candidate-badge">使用中</span>}
                      </button>
                    </div>
                  );
                })}
              </div>
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
    </aside>
  );
}

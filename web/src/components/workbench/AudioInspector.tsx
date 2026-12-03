import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { useWorkbench } from '../../store';
import type { AudioData } from '../../types';
import {
  ChevronRight,
  Download,
  ListMusic,
  Pause,
  Play,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { Button } from '../common/Button';
import { Select, type SelectBadgeTone, type SelectOption } from '../common/Select';
import { Slider } from '../common/Slider';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../ui/collapsible';
import { Textarea } from '../ui/textarea';
import { useAudioProgress, useWaveform } from '../../audioWave';
import { clock, pad } from '../../utils/format';

const BAR_COUNT = 52;

export function AudioInspector({ node }: { node: { id: string; data: AudioData } }) {
  const data = node.data;
  const run = data.run;
  const config = useWorkbench((s) => s.project?.config);
  const projectId = useWorkbench((s) => s.projectId);
  const selectNode = useWorkbench((s) => s.selectNode);
  const setSettingsOpen = useWorkbench((s) => s.setSettingsOpen);
  const audioPlayerOpen = useWorkbench((s) => s.audioPlayerOpen);
  const setAudioPlayerOpen = useWorkbench((s) => s.setAudioPlayerOpen);
  const patchAudioNode = useWorkbench((s) => s.patchAudioNode);
  const generateAudio = useWorkbench((s) => s.generateAudio);
  const selectAudioCandidate = useWorkbench((s) => s.selectAudioCandidate);
  const clearAudioRun = useWorkbench((s) => s.clearAudioRun);
  const deleteAudioNode = useWorkbench((s) => s.deleteAudioNode);

  const audioRef = useRef<HTMLAudioElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  const autoplayRef = useRef<string | null>(null);
  const [text, setText] = useState(data.text);
  const [speaker, setSpeaker] = useState(data.speaker || '');
  const [contextText, setContextText] = useState(data.contextText || '');
  const [overrideOpen, setOverrideOpen] = useState(Boolean(data.speaker || data.contextText));
  const [saving, setSaving] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [candidatesOpen, setCandidatesOpen] = useState(run.candidates.length > 1);

  const busy = run.status === 'queued' || run.status === 'running';
  const candidate =
    run.candidates.find((item) => item.id === run.selectedId) ||
    run.candidates[run.candidates.length - 1] ||
    null;
  const stale = Boolean(candidate) && run.textHash !== data.textHash;
  const duration = candidate?.durationSec || 0;
  const dirty =
    text.trim() !== data.text ||
    speaker.trim() !== (data.speaker || '') ||
    contextText.trim() !== (data.contextText || '');

  const audioProvider = config?.audio.provider || 'indextts';
  const volcConfig = config?.audio.volc;
  const effectiveSpeaker = (speaker.trim() || volcConfig?.speaker || '').trim();
  const voiceMissing = audioProvider === 'indextts' && config?.audio.hasVoice === false;
  const volcKeyMissing = audioProvider === 'volcengine' && volcConfig?.hasKey === false;
  const volcSpeakerMissing =
    audioProvider === 'volcengine' && !volcKeyMissing && !effectiveSpeaker;
  const notReady = voiceMissing || volcKeyMissing || volcSpeakerMissing;
  const showVolcOverrides =
    audioProvider === 'volcengine' || Boolean(data.speaker || data.contextText);
  const savedVolcVoices = (volcConfig?.voices || []).filter(
    (item) => item.resourceId === (volcConfig?.resourceId || 'seed-tts-2.0'),
  );
  const speakerMatchesSaved = savedVolcVoices.some((item) => item.id === speaker.trim());
  const globalSpeakerVoice = savedVolcVoices.find((item) => item.id === volcConfig?.speaker);
  const globalSpeakerLabel =
    globalSpeakerVoice?.label || volcConfig?.speaker || '未设置';
  const inspectorVoiceOptions: SelectOption<string>[] = [
    { value: '', label: `跟随全局（${globalSpeakerLabel}）` },
    ...savedVolcVoices.map((voice) => {
      const badgeTone: SelectBadgeTone =
        voice.ready === true
          ? 'ready'
          : voice.status === 1
            ? 'pending'
            : voice.status === 0 || voice.status === 3
              ? 'bad'
              : 'neutral';
      return {
        value: voice.id,
        label: voice.label || voice.id,
        sub: voice.label && voice.label !== voice.id ? voice.id : undefined,
        badge: voice.statusLabel || undefined,
        badgeTone: voice.statusLabel ? badgeTone : undefined,
      };
    }),
  ];
  const hasNodeOverride = Boolean(speaker.trim() || contextText.trim());
  const working = busy || submitting;

  const bars = useWaveform(candidate, projectId, node.id, BAR_COUNT, data.textHash || data.text);
  const paint = useAudioProgress({
    audioRef,
    trackRef,
    timeRef,
    duration,
    playing,
    showTotal: false,
  });

  useEffect(() => {
    setText(data.text);
    setSpeaker(data.speaker || '');
    setContextText(data.contextText || '');
    setOverrideOpen(Boolean(data.speaker || data.contextText));
    setPlaying(false);
    paint();
  }, [node.id, paint]);

  const hasManyCandidates = run.candidates.length > 1;
  useEffect(() => {
    setCandidatesOpen(hasManyCandidates);
  }, [node.id, hasManyCandidates]);

  useEffect(() => {
    if (busy) setSubmitting(false);
  }, [busy]);

  useEffect(() => {
    setPlaying(false);
    paint();
  }, [candidate?.id, paint]);

  useEffect(() => {
    const audio = audioRef.current;
    if (audio) audio.volume = muted ? 0 : volume;
  }, [volume, muted, candidate?.id]);

  useEffect(() => {
    if (autoplayRef.current !== candidate?.id) return;
    autoplayRef.current = null;
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = 0;
    void audio.play().catch(() => setPlaying(false));
  }, [candidate?.id]);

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
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) void audio.play().catch(() => setPlaying(false));
    else audio.pause();
  };

  const seekAt = (clientX: number, element: HTMLElement) => {
    const audio = audioRef.current;
    if (!audio || !duration) return;
    const rect = element.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    audio.currentTime = ratio * duration;
    paint();
  };

  const startSeek = (event: PointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('button, a')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    seekAt(event.clientX, event.currentTarget);
  };

  const moveSeek = (event: PointerEvent<HTMLDivElement>) => {
    if (event.buttons !== 1) return;
    seekAt(event.clientX, event.currentTarget);
  };

  const save = async () => {
    if (!dirty || !text.trim() || saving) return false;
    setSaving(true);
    try {
      const ok = await patchAudioNode(node.id, {
        text: text.trim(),
        speaker: speaker.trim(),
        contextText: contextText.trim(),
      });
      if (!ok) {
        setText(data.text);
        setSpeaker(data.speaker || '');
        setContextText(data.contextText || '');
      }
      return ok;
    } finally {
      setSaving(false);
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

  const remove = () => {
    if (!window.confirm(`删除音频节点 ${pad(data.no)}？生成的音频也会一并删除。`)) {
      return;
    }
    audioRef.current?.pause();
    void deleteAudioNode(node.id);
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
          <div
            ref={trackRef}
            className={`audio-hero-wave nodrag ${candidate ? '' : 'is-empty'}`}
            onPointerDown={startSeek}
            onPointerMove={moveSeek}
            role="presentation"
          >
            <span className="audio-wave audio-wave-base" aria-hidden="true">
              {bars.map((height, index) => (
                <i key={index} style={{ height: `${height}%` }} />
              ))}
            </span>
            <span className="audio-wave audio-wave-fill" aria-hidden="true">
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
                onClick={() => setMuted((value) => !value)}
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
                  setVolume(next);
                  if (next > 0) setMuted(false);
                }}
              />
            </div>

            <div className="audio-hero-transport">
              <span className="audio-hero-time" ref={timeRef}>
                {clock(0)}
              </span>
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
                <>
                  <button
                    type="button"
                    className={`audio-hero-download${audioPlayerOpen ? ' is-active' : ''}`}
                    onClick={() => setAudioPlayerOpen(!audioPlayerOpen)}
                    title={audioPlayerOpen ? '关闭连播试听' : '从当前节点连续试听整条音频链'}
                    aria-label={audioPlayerOpen ? '关闭连播试听' : '从当前节点连续试听'}
                    aria-pressed={audioPlayerOpen}
                  >
                    <ListMusic size={14} />
                  </button>
                  <a
                    className="audio-hero-download"
                    href={candidate.url}
                    download={candidate.filename || undefined}
                    title="下载当前音频"
                    aria-label="下载当前音频"
                  >
                    <Download size={14} />
                  </a>
                </>
              )}
            </div>
          </div>

          {candidate && (
            <audio
              ref={audioRef}
              src={candidate.url}
              preload="metadata"
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onTimeUpdate={paint}
              onLoadedMetadata={paint}
              onEnded={(event) => {
                setPlaying(false);
                event.currentTarget.currentTime = 0;
                paint();
              }}
            />
          )}
        </section>

        <div className="deck">
          <Button
            type="button"
            variant="primary"
            block
            disabled={working || notReady || !text.trim()}
            aria-busy={working}
            onClick={() => void generate()}
          >
            {working && <span className="spinner tiny" />}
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
              未配置音色 ID，请在下方填写或
              <Button type="button" className="link-mini" onClick={() => setSettingsOpen(true)}>
                去系统设置
              </Button>
            </div>
          ) : (
            run.status === 'error' && <div className="deck-error">{run.error}</div>
          )}
        </div>

        <section className="panel">
          <div className="panel-head">
            <span className="eyebrow">配音文本</span>
            <span className="audio-char-count">{text.length} 字</span>
          </div>
          <Textarea
            className="audio-text-area"
            rows={6}
            spellCheck={false}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <div className="panel-foot">
            <Button
              type="button"
              disabled={!dirty || !text.trim() || saving}
              onClick={() => void save()}
            >
              {saving ? '保存中…' : '保存修改'}
            </Button>
          </div>
        </section>

        {showVolcOverrides && (
          <Collapsible
            className="panel collapsible"
            open={overrideOpen}
            onOpenChange={setOverrideOpen}
          >
            <CollapsibleTrigger className="collapsible-trigger">
              <span className="eyebrow">豆包语音参数</span>
              <span className="audio-char-count">{hasNodeOverride ? '已覆盖' : '跟随全局'}</span>
              <span className="chev">
                <ChevronRight size={14} />
              </span>
            </CollapsibleTrigger>
            <CollapsibleContent className="collapsible-content">
              <div className="collapsible-body audio-override-body">
                <div className="audio-override-field">
                  <span>音色（仅音色库）</span>
                  {savedVolcVoices.length > 0 ? (
                    <Select
                      label="节点音色"
                      size="sm"
                      value={speakerMatchesSaved ? speaker.trim() : ''}
                      options={inspectorVoiceOptions}
                      onChange={setSpeaker}
                    />
                  ) : (
                    <Button
                      type="button"
                      block
                      onClick={() => setSettingsOpen(true)}
                    >
                      音色库为空，前往系统设置添加
                    </Button>
                  )}
                </div>
                {volcConfig?.resourceId !== 'seed-icl-2.0' && (
                  <label className="audio-override-field">
                    <span>语音指令（选填，不计费）</span>
                    <Textarea
                      className="audio-override-textarea"
                      rows={2}
                      spellCheck={false}
                      value={contextText}
                      placeholder={
                        volcConfig?.contextText
                          ? `默认：${volcConfig.contextText}`
                          : '例如：用特别痛心的语气慢一点说'
                      }
                      onChange={(event) => setContextText(event.target.value)}
                    />
                  </label>
                )}
                <div className="audio-override-foot">
                  {hasNodeOverride && (
                    <Button
                      type="button"
                      onClick={() => {
                        setSpeaker('');
                        setContextText('');
                      }}
                    >
                      恢复默认
                    </Button>
                  )}
                  <Button
                    type="button"
                    disabled={!dirty || !text.trim() || saving}
                    onClick={() => void save()}
                  >
                    {saving ? '保存中…' : '保存'}
                  </Button>
                </div>
              </div>
            </CollapsibleContent>
          </Collapsible>
        )}

        {run.candidates.length > 0 && (
          <Collapsible
            className="panel collapsible"
            open={candidatesOpen}
            onOpenChange={setCandidatesOpen}
          >
            <CollapsibleTrigger className="collapsible-trigger">
              <span className="eyebrow">候选音频</span>
              <span className="audio-char-count">{run.candidates.length} 条</span>
              <span className="chev">
                <ChevronRight size={14} />
              </span>
            </CollapsibleTrigger>
            <CollapsibleContent className="collapsible-content">
              <div className="collapsible-body audio-candidates">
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
                            const audio = audioRef.current;
                            if (!audio) return;
                            if (audio.paused) void audio.play().catch(() => setPlaying(false));
                            else audio.pause();
                            return;
                          }
                          autoplayRef.current = item.id;
                          void selectAudioCandidate(node.id, item.id);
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

      <footer className="inspector-foot">
        {run.candidates.length > 0 && (
          <Button
            type="button"
            className="audio-clear-btn"
            onClick={() => void clearAudioRun(node.id)}
            disabled={busy}
          >
            清空音频
          </Button>
        )}
        <Button type="button" className="audio-delete-btn" onClick={remove}>
          <Trash2 size={13} />
          删除节点
        </Button>
      </footer>
    </aside>
  );
}

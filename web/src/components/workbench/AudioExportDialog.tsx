import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Pause, Play, RotateCcw } from 'lucide-react';
import { useWorkbench } from '../../store';
import type {
  AudioData,
  AudioEnhance,
  AudioExportJob,
  AudioExportOptions,
  AudioFormat,
  AudioPauseMode,
} from '../../types';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { Segmented } from '../common/Segmented';
import { Slider } from '../common/Slider';
import { readStoredJson, writeStoredJson } from '../../utils/storage';
import { clock, formatDateTime, formatSize, pad } from '../../utils/format';
import { clampOr, roundTo } from '../../utils/number';

type PauseMode = AudioPauseMode;

// 服务端固定按 44.1kHz 输出，用它估算文件大小
const SAMPLE_RATE = 44100;
const FILENAME_MAX = 80;

const FORMAT_OPTIONS: { value: AudioFormat; label: string }[] = [
  { value: 'mp3', label: 'MP3' },
  { value: 'wav', label: 'WAV' },
];

const ENHANCE_OPTIONS: { value: AudioEnhance; label: string }[] = [
  { value: 'off', label: '原声' },
  { value: 'level', label: '响度均衡' },
  { value: 'voice', label: '人声增强' },
];

const PAUSE_OPTIONS: { value: PauseMode; label: string }[] = [
  { value: 'off', label: '关闭' },
  { value: 'light', label: '轻微' },
  { value: 'standard', label: '标准' },
  { value: 'tight', label: '紧凑' },
  { value: 'custom', label: '自定义' },
];

const PAUSE_PRESETS: Record<Exclude<PauseMode, 'custom'>, { threshold: number; target: number }> = {
  off: { threshold: 0, target: 0 },
  light: { threshold: 1, target: 0.4 },
  standard: { threshold: 0.6, target: 0.3 },
  tight: { threshold: 0.4, target: 0.2 },
};

const BITRATE_OPTIONS = [128, 192, 320].map((value) => ({
  value,
  label: `${value}k`,
}));

const BITS_OPTIONS = [16, 24].map((value) => ({
  value,
  label: `${value}bit`,
}));

const CHANNEL_OPTIONS: { value: 1 | 2; label: string }[] = [
  { value: 1, label: '单声道' },
  { value: 2, label: '立体声' },
];

const STORAGE_KEY = 'storyboard.audioExport.settings';

interface Settings {
  format: AudioFormat;
  gapSec: number;
  gainDb: number;
  enhance: AudioEnhance;
  bitrate: number;
  bits: number;
  channels: 1 | 2;
  pauseMode: PauseMode;
  pauseThresholdSec: number;
  pauseTargetSec: number;
  filename: string;
}

const DEFAULTS: Settings = {
  format: 'mp3',
  gapSec: 0,
  gainDb: 0,
  enhance: 'level',
  bitrate: 192,
  bits: 16,
  channels: 1,
  pauseMode: 'standard',
  pauseThresholdSec: 0.6,
  pauseTargetSec: 0.3,
  filename: '',
};

function loadSettings(): Settings {
  const raw = readStoredJson<Partial<Settings>>('local', STORAGE_KEY);
  if (!raw || typeof raw !== 'object') return DEFAULTS;
  const pauseModes: PauseMode[] = ['off', 'light', 'standard', 'tight', 'custom'];
  const enhances: AudioEnhance[] = ['off', 'level', 'voice'];
  const pauseMode = pauseModes.includes(raw.pauseMode as PauseMode)
    ? (raw.pauseMode as PauseMode)
    : DEFAULTS.pauseMode;
  const enhance = enhances.includes(raw.enhance as AudioEnhance)
    ? (raw.enhance as AudioEnhance)
    : DEFAULTS.enhance;
  return {
    format: raw.format === 'wav' ? 'wav' : 'mp3',
    gapSec: roundTo(clampOr(raw.gapSec, 0, 2, 0), 1),
    gainDb: roundTo(clampOr(raw.gainDb, -12, 12, 0), 1),
    enhance,
    bitrate: [128, 192, 320].includes(Number(raw.bitrate)) ? Number(raw.bitrate) : 192,
    bits: Number(raw.bits) === 24 ? 24 : 16,
    channels: Number(raw.channels) === 2 ? 2 : 1,
    pauseMode,
    pauseThresholdSec: roundTo(clampOr(raw.pauseThresholdSec, 0.3, 2, 0.6), 1),
    pauseTargetSec: roundTo(clampOr(raw.pauseTargetSec, 0.1, 1, 0.3), 1),
    filename: typeof raw.filename === 'string' ? raw.filename.slice(0, FILENAME_MAX) : '',
  };
}

function statusLabel(job: AudioExportJob): string {
  if (job.status === 'done') return '已完成';
  if (job.status === 'error') return '失败';
  if (job.status === 'canceled') return '已取消';
  return job.stage;
}

function jobSummary(job: AudioExportJob): string {
  const options: AudioExportOptions = job.options || ({} as AudioExportOptions);
  const parts = [
    String(options.format || 'mp3').toUpperCase(),
    `${job.nodes} 条`,
    clock(job.durationSec),
    formatSize(job.size),
  ];
  const gap = Number(options.gapSec) || 0;
  if (gap > 0) parts.push(`间隔 ${gap.toFixed(1)}s`);
  const gain = Number(options.gainDb) || 0;
  if (gain) parts.push(`${gain > 0 ? '+' : ''}${gain.toFixed(1)}dB`);
  if (options.enhance === 'voice') parts.push('人声增强');
  else if (options.enhance === 'level') parts.push('响度均衡');
  if (options.pauseMode && options.pauseMode !== 'off') {
    parts.push(`停顿 ${(Number(options.pauseTargetSec) || 0).toFixed(1)}s`);
  }
  return parts.join(' · ');
}

function pauseNote(job: AudioExportJob): string {
  const options = job.options;
  if (!options?.pauseMode || options.pauseMode === 'off') return '';
  return ` · 停顿 ${(Number(options.pauseTargetSec) || 0).toFixed(1)}s`;
}

const SILENCE_PEAK = 0.08;

/**
 * 合成结果预览条：原生 <audio controls> 在深色卡片里是个格格不入的灰胶囊，
 * 这里换成与底部播放器同款的迷你控件（播放按钮 + 可拖动进度 + 时间）。
 */
function ResultPlayer({ src, durationSec }: { src: string; durationSec: number }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(durationSec);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setPlaying(false);
    setTime(0);
    setFailed(false);
    setDuration(durationSec);
  }, [src, durationSec]);

  const toggle = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) void audio.play().catch(() => setPlaying(false));
    else audio.pause();
  };

  const seek = (next: number) => {
    const audio = audioRef.current;
    const clamped = Math.max(0, Math.min(duration || next, next));
    if (audio) audio.currentTime = clamped;
    setTime(clamped);
  };

  return (
    <div className="audio-result-player">
      <button
        type="button"
        className="audio-result-play"
        onClick={toggle}
        disabled={failed}
        title={playing ? '暂停' : '播放'}
        aria-label={playing ? '暂停' : '播放'}
      >
        {playing ? <Pause size={13} /> : <Play size={13} />}
      </button>
      <div className="audio-result-track">
        <Slider
          label="预览进度"
          value={Math.min(time, duration || time)}
          min={0}
          max={Math.max(0.01, duration)}
          step={0.05}
          keyStep={1}
          disabled={failed || !duration}
          formatValue={(value) => clock(value)}
          onChange={seek}
        />
      </div>
      <span className="audio-result-time">
        {failed ? (
          '预览加载失败'
        ) : (
          <>
            <b>{clock(time)}</b>
            <i>/</i>
            {duration ? clock(duration) : '—'}
          </>
        )}
      </span>
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
        onLoadedMetadata={(event) => {
          const next = Number(event.currentTarget.duration);
          if (Number.isFinite(next) && next > 0) setDuration(next);
        }}
        onEnded={() => {
          setPlaying(false);
          setTime(0);
        }}
        onError={() => {
          setPlaying(false);
          setFailed(true);
        }}
      />
    </div>
  );
}

function estimateClipSeconds(
  candidate: { durationSec: number; peaks?: number[] },
  pauseMode: PauseMode,
  threshold: number,
  target: number,
): number {
  const duration = Number(candidate.durationSec) || 0;
  const peaks = candidate.peaks;
  if (pauseMode === 'off' || !duration || !Array.isArray(peaks) || peaks.length < 8)
    return duration;
  const unit = duration / peaks.length;
  let saved = 0;
  let runStart = -1;
  for (let index = 0; index <= peaks.length; index += 1) {
    const silent = index < peaks.length && peaks[index] < SILENCE_PEAK;
    if (silent && runStart < 0) {
      runStart = index;
      continue;
    }
    if (silent || runStart < 0) continue;
    const runLength = (index - runStart) * unit;
    if (runStart === 0 || index === peaks.length) saved += Math.max(0, runLength - 0.04);
    else if (runLength >= threshold) saved += Math.max(0, runLength - target);
    runStart = -1;
  }
  return Math.max(0.2, duration - saved);
}

export function AudioExportDialog() {
  const open = useWorkbench((s) => s.audioExportOpen);
  const setOpen = useWorkbench((s) => s.setAudioExportOpen);
  const nodes = useWorkbench((s) => s.nodes);
  const job = useWorkbench((s) => s.audioExportJob);
  const history = useWorkbench((s) => s.audioExportHistory);
  const missingFromServer = useWorkbench((s) => s.audioExportMissing);
  const error = useWorkbench((s) => s.audioExportError);
  const starting = useWorkbench((s) => s.audioExportStarting);
  const startAudioExport = useWorkbench((s) => s.startAudioExport);
  const cancelAudioExport = useWorkbench((s) => s.cancelAudioExport);
  const viewAudioExport = useWorkbench((s) => s.viewAudioExport);

  const saved = useMemo(() => loadSettings(), []);
  const [format, setFormat] = useState<AudioFormat>(saved.format);
  const [gapSec, setGapSec] = useState(saved.gapSec);
  const [gainDb, setGainDb] = useState(saved.gainDb);
  const [enhance, setEnhance] = useState<AudioEnhance>(saved.enhance);
  const [bitrate, setBitrate] = useState(saved.bitrate);
  const [bits, setBits] = useState(saved.bits);
  const [channels, setChannels] = useState<1 | 2>(saved.channels);
  const [pauseMode, setPauseMode] = useState<PauseMode>(saved.pauseMode);
  const [pauseThresholdSec, setPauseThresholdSec] = useState(saved.pauseThresholdSec);
  const [pauseTargetSec, setPauseTargetSec] = useState(saved.pauseTargetSec);
  const [filename, setFilename] = useState(saved.filename);
  const [allowMissing, setAllowMissing] = useState(false);

  useEffect(() => {
    if (open) setAllowMissing(false);
  }, [open]);

  const summary = useMemo(() => {
    let duration = 0;
    let clips = 0;
    const missing: number[] = [];
    for (const node of nodes) {
      if (node.type !== 'audio') continue;
      const run = (node.data as AudioData).run;
      const candidate =
        run.candidates.find((item) => item.id === run.selectedId) ||
        run.candidates[run.candidates.length - 1];
      if (!candidate) {
        missing.push(node.data.no);
        continue;
      }
      clips += 1;
      duration += estimateClipSeconds(candidate, pauseMode, pauseThresholdSec, pauseTargetSec);
    }
    duration += gapSec * Math.max(0, clips - 1);
    return { total: clips + missing.length, clips, duration, missing };
  }, [nodes, gapSec, pauseMode, pauseThresholdSec, pauseTargetSec]);

  // 按当前参数估算体积：MP3 走码率，WAV 走 采样率 × 位深 × 声道
  const estimatedSize = useMemo(() => {
    if (!summary.duration) return 0;
    if (format === 'wav') {
      return Math.round(summary.duration * SAMPLE_RATE * (bits / 8) * channels);
    }
    return Math.round((summary.duration * bitrate * 1000) / 8);
  }, [summary.duration, format, bits, bitrate, channels]);

  if (!open) return null;

  const running = job?.status === 'queued' || job?.status === 'running';
  const locked = running || starting;
  const missing = Array.from(new Set([...summary.missing, ...missingFromServer])).sort(
    (a, b) => a - b,
  );
  const blocked = missing.length > 0 && !allowMissing;
  const canStart = summary.clips > 0 && !blocked && !running && !starting;
  const done = job?.status === 'done' && Boolean(job.url);
  const recent = history.slice(0, 6);
  const src = job?.url
    ? `${job.url}?v=${job.finishedAt ? Date.parse(job.finishedAt) || job.id : job.id}`
    : null;

  const specText = [
    format.toUpperCase(),
    format === 'wav' ? `${bits}bit` : `${bitrate}k`,
    channels === 2 ? '立体声' : '单声道',
    clock(summary.duration),
    estimatedSize ? `约 ${formatSize(estimatedSize)}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const choosePause = (mode: PauseMode) => {
    setPauseMode(mode);
    if (mode === 'custom') return;
    const preset = PAUSE_PRESETS[mode];
    setPauseThresholdSec(preset.threshold);
    setPauseTargetSec(preset.target);
  };

  const changePauseThreshold = (next: number) => {
    setPauseMode('custom');
    setPauseThresholdSec(next);
    setPauseTargetSec((current) => Math.min(current, Math.max(0.1, roundTo(next - 0.1, 1))));
  };

  const changePauseTarget = (next: number) => {
    setPauseMode('custom');
    setPauseTargetSec(Math.min(next, Math.max(0.1, roundTo(pauseThresholdSec - 0.1, 1))));
  };

  const resetDefaults = () => {
    setFormat(DEFAULTS.format);
    setGapSec(DEFAULTS.gapSec);
    setGainDb(DEFAULTS.gainDb);
    setEnhance(DEFAULTS.enhance);
    setBitrate(DEFAULTS.bitrate);
    setBits(DEFAULTS.bits);
    setChannels(DEFAULTS.channels);
    setPauseMode(DEFAULTS.pauseMode);
    setPauseThresholdSec(DEFAULTS.pauseThresholdSec);
    setPauseTargetSec(DEFAULTS.pauseTargetSec);
  };

  const start = () => {
    const settings: Settings = {
      format,
      gapSec,
      gainDb,
      enhance,
      bitrate,
      bits,
      channels,
      pauseMode,
      pauseThresholdSec,
      pauseTargetSec,
      filename: filename.trim(),
    };
    writeStoredJson('local', STORAGE_KEY, settings);
    void startAudioExport({
      ...settings,
      allowMissing,
      nodeIds: [],
    });
  };

  return (
    <Modal
      title="合成音频"
      size="lg"
      className="audio-export-modal"
      onClose={() => setOpen(false)}
      footer={
        <div className="audio-export-foot">
          {running && job ? (
            <>
              <div className="audio-export-foot-progress">
                <div className="audio-export-foot-text">
                  <b>{job.stage}</b>
                  <span>{jobSummary(job)}</span>
                </div>
                <div className="audio-export-bar">
                  <i style={{ width: `${Math.max(2, job.progress)}%` }} />
                </div>
              </div>
              <span className="audio-export-percent">
                {job.progress}
                <i>%</i>
              </span>
              <Button type="button" onClick={() => void cancelAudioExport(job.id)}>
                取消合成
              </Button>
            </>
          ) : (
            <>
              <div className="audio-export-spec">
                <span className="audio-export-spec-main">{specText}</span>
              </div>
              <div className="audio-export-foot-actions">
                <Button type="button" onClick={() => setOpen(false)}>
                  关闭
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  disabled={!canStart}
                  aria-busy={starting || undefined}
                  onClick={start}
                >
                  {starting ? '提交中…' : done ? '重新合成' : '开始合成'}
                </Button>
              </div>
            </>
          )}
        </div>
      }
    >
      <div className="audio-export-layout">
        <aside className="audio-export-side">
          <div className="audio-export-summary">
            <div className="audio-export-stat">
              <span>音频节点</span>
              <b>{summary.total}</b>
            </div>
            <div className="audio-export-stat">
              <span>可合成</span>
              <b>{summary.clips}</b>
            </div>
            <div className="audio-export-stat">
              <span>预计时长</span>
              <b>{clock(summary.duration)}</b>
            </div>
            <div className="audio-export-stat">
              <span>预计大小</span>
              <b>{estimatedSize ? formatSize(estimatedSize) : '—'}</b>
            </div>
          </div>

          {!running && missing.length > 0 && (
            <div className="audio-export-warn">
              <div className="audio-export-warn-head">
                <span className="audio-export-warn-title">{missing.length} 个节点未生成</span>
                <label className="audio-export-check">
                  <input
                    type="checkbox"
                    checked={allowMissing}
                    onChange={(event) => setAllowMissing(event.target.checked)}
                  />
                  <span>跳过未生成</span>
                </label>
              </div>
              <div className="audio-export-warn-list">
                {missing.slice(0, 10).map((no) => (
                  <span key={no}>音频 {pad(no)}</span>
                ))}
                {missing.length > 10 && <span>等 {missing.length} 个</span>}
              </div>
            </div>
          )}

          {!running && error && <div className="audio-export-error">{error}</div>}

          {!running && job?.status === 'error' && !error && (
            <div className="audio-export-error">{job.error || '合成失败'}</div>
          )}

          {!running && done && job && src && (
            <div className="audio-export-result">
              <div className="audio-export-result-head">
                <span className="audio-export-result-title">合成结果</span>
                <a
                  className="audio-export-download"
                  href={job.url!}
                  download={job.filename || undefined}
                >
                  <Download size={13} />
                  下载音频
                </a>
              </div>
              <ResultPlayer src={src} durationSec={Number(job.durationSec) || 0} />
            </div>
          )}

          {recent.length > 0 && (
            <div className="audio-export-history">
              <div className="audio-export-history-title">最近合成</div>
              {recent.map((item) => (
                <Button
                  key={item.id}
                  type="button"
                  className={`audio-export-history-row ${job?.id === item.id ? 'on' : ''}`}
                  onClick={() => viewAudioExport(item)}
                >
                  <span className="audio-export-history-time">
                    {formatDateTime(item.createdAt)}
                  </span>
                  <span className="audio-export-history-meta">
                    {String(item.options.format || 'mp3').toUpperCase()} · {clock(item.durationSec)}
                    · {formatSize(item.size)}
                    {pauseNote(item)}
                  </span>
                  <span className={`audio-export-history-status ${item.status}`}>
                    {statusLabel(item)}
                  </span>
                </Button>
              ))}
            </div>
          )}
        </aside>

        <section className="audio-export-main">
          <header className="audio-export-main-head">
            <span className="audio-export-main-title">导出设置</span>
            <Button
              type="button"
              className="audio-export-reset"
              disabled={locked}
              onClick={resetDefaults}
            >
              <RotateCcw size={12} />
              恢复默认
            </Button>
          </header>

          <div className="audio-export-group">
            <div className="audio-export-group-title">输出</div>

            <div className="audio-export-row">
              <span className="audio-export-label">文件名</span>
              <div className="audio-export-filename">
                <input
                  value={filename}
                  maxLength={FILENAME_MAX}
                  placeholder="留空自动命名"
                  disabled={locked}
                  onChange={(event) => setFilename(event.target.value)}
                />
                <span className="audio-export-ext">.{format}</span>
              </div>
            </div>

            <div className="audio-export-row">
              <span className="audio-export-label">格式</span>
              <Segmented
                label="格式"
                options={FORMAT_OPTIONS}
                value={format}
                disabled={locked}
                compact
                onChange={(value) => setFormat(value)}
              />
            </div>

            <div className="audio-export-row">
              <span className="audio-export-label">{format === 'wav' ? '位深' : '码率'}</span>
              <Segmented
                label={format === 'wav' ? '位深' : '码率'}
                options={format === 'wav' ? BITS_OPTIONS : BITRATE_OPTIONS}
                value={format === 'wav' ? bits : bitrate}
                disabled={locked}
                compact
                onChange={(value) => {
                  if (format === 'wav') setBits(value);
                  else setBitrate(value);
                }}
              />
            </div>

            <div className="audio-export-row">
              <span className="audio-export-label">声道</span>
              <Segmented
                label="声道"
                options={CHANNEL_OPTIONS}
                value={channels}
                disabled={locked}
                compact
                onChange={(value) => setChannels(value)}
              />
            </div>
          </div>

          <div className="audio-export-group">
            <div className="audio-export-group-title">混音</div>

            <div className="audio-export-row">
              <span className="audio-export-label">节点间隔</span>
              <div className="audio-export-slider">
                <Slider
                  label="节点间隔"
                  value={gapSec}
                  min={0}
                  max={2}
                  step={0.1}
                  disabled={locked}
                  formatValue={(value) => (value === 0 ? '无缝' : `${value.toFixed(1)} 秒`)}
                  onChange={setGapSec}
                />
                <span className="audio-export-slider-value">
                  {gapSec === 0 ? '无缝' : `${gapSec.toFixed(1)}s`}
                </span>
              </div>
            </div>

            <div className="audio-export-row">
              <span className="audio-export-label">音量</span>
              <div className="audio-export-slider">
                <Slider
                  label="音量"
                  value={gainDb}
                  min={-12}
                  max={12}
                  step={0.5}
                  keyStep={1}
                  disabled={locked}
                  formatValue={(value) =>
                    value === 0 ? '原声' : `${value > 0 ? '+' : ''}${value.toFixed(1)} dB`
                  }
                  onChange={setGainDb}
                />
                <span className="audio-export-slider-value">
                  {gainDb === 0 ? '0 dB' : `${gainDb > 0 ? '+' : ''}${gainDb.toFixed(1)} dB`}
                </span>
              </div>
            </div>
          </div>

          <div className="audio-export-group">
            <div className="audio-export-group-title">处理</div>

            <div className="audio-export-row">
              <span className="audio-export-label">停顿整理</span>
              <Segmented
                label="停顿整理"
                options={PAUSE_OPTIONS}
                value={pauseMode}
                disabled={locked}
                compact
                onChange={choosePause}
              />
            </div>

            {pauseMode === 'custom' && (
              <>
                <div className="audio-export-row">
                  <span className="audio-export-label">长停顿</span>
                  <div className="audio-export-slider">
                    <Slider
                      label="长停顿判定"
                      value={pauseThresholdSec}
                      min={0.3}
                      max={2}
                      step={0.1}
                      disabled={locked}
                      formatValue={(value) => `超过 ${value.toFixed(1)} 秒`}
                      onChange={changePauseThreshold}
                    />
                    <span className="audio-export-slider-value">
                      ≥{pauseThresholdSec.toFixed(1)}s
                    </span>
                  </div>
                </div>
                <div className="audio-export-row">
                  <span className="audio-export-label">压缩到</span>
                  <div className="audio-export-slider">
                    <Slider
                      label="停顿压缩到"
                      value={pauseTargetSec}
                      min={0.1}
                      max={1}
                      step={0.1}
                      disabled={locked}
                      formatValue={(value) => `${value.toFixed(1)} 秒`}
                      onChange={changePauseTarget}
                    />
                    <span className="audio-export-slider-value">{pauseTargetSec.toFixed(1)}s</span>
                  </div>
                </div>
              </>
            )}

            <div className="audio-export-row">
              <span className="audio-export-label">音质处理</span>
              <Segmented
                label="音质处理"
                options={ENHANCE_OPTIONS}
                value={enhance}
                disabled={locked}
                compact
                onChange={(value) => setEnhance(value)}
              />
            </div>
          </div>
        </section>
      </div>
    </Modal>
  );
}

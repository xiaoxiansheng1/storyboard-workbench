import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useWorkbench } from '../../store';
import type { SettingsPatch } from '../../store/settings';
import { api } from '../../api';
import type {
  AudioHealth,
  AudioInferMode,
  AudioProvider,
  AudioTestResult,
  VolcAudioFormat,
  VolcResourceId,
  VolcVoiceItem,
} from '../../types';
import {
  AudioLines,
  ChevronRight,
  Image as ImageIcon,
  Mic,
  Plus,
  RotateCcw,
  type LucideIcon,
} from 'lucide-react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { Segmented } from '../common/Segmented';
import { Select, type SelectBadgeTone, type SelectOption } from '../common/Select';
import { Slider } from '../common/Slider';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../ui/collapsible';
import { VoiceLibraryPanel, type VoiceLibraryScope } from './VoiceLibraryPanel';
import { errorMessage } from '../../utils/error';
import { parseIntInRange } from '../../utils/number';

type LimitKey = 'concurrency' | 'maxBatch';

type SettingsTab = 'image' | 'audio' | 'voices';

type AudioServiceMode = 'indextts' | 'seed-tts-2.0' | 'seed-icl-2.0';

const TABS: { id: SettingsTab; label: string; icon: LucideIcon }[] = [
  { id: 'image', label: '生图', icon: ImageIcon },
  { id: 'audio', label: '语音合成', icon: AudioLines },
  { id: 'voices', label: '音色库', icon: Mic },
];

const LIMIT_FIELDS: { key: LimitKey; label: string; min: number; max: number }[] = [
  { key: 'concurrency', label: '并发数', min: 1, max: 8 },
  { key: 'maxBatch', label: '单次批量上限', min: 1, max: 500 },
];

const LANG_OPTIONS: { value: 'zh' | 'en'; label: string }[] = [
  { value: 'zh', label: '中文提示词' },
  { value: 'en', label: 'English 提示词' },
];

const SIZE_OPTIONS: { value: string; label: string }[] = [
  { value: '1:1', label: '1:1 方形' },
  { value: '4:3', label: '4:3 横屏' },
  { value: '3:4', label: '3:4 竖屏' },
  { value: '16:9', label: '16:9 横屏' },
  { value: '9:16', label: '9:16 竖屏' },
];

const AUDIO_SERVICE_OPTIONS: { value: AudioServiceMode; label: string }[] = [
  { value: 'indextts', label: 'IndexTTS' },
  { value: 'seed-tts-2.0', label: '豆包大模型 2.0' },
  { value: 'seed-icl-2.0', label: '豆包复刻 2.0' },
];

const INFER_OPTIONS: { value: AudioInferMode; label: string }[] = [
  { value: '普通推理', label: '普通推理' },
  { value: '批次推理', label: '批次推理' },
];

const VOLC_FORMAT_OPTIONS: { value: VolcAudioFormat; label: string }[] = [
  { value: 'mp3', label: 'MP3' },
  { value: 'ogg_opus', label: 'OGG Opus' },
];

const VOLC_SAMPLE_RATE_OPTIONS: SelectOption<string>[] = [
  8000, 16000, 22050, 24000, 32000, 44100, 48000,
].map((rate) => ({ value: String(rate), label: `${rate} Hz` }));

const VOLC_BIT_RATE_OPTIONS: { value: string; label: string }[] = [
  { value: '64000', label: '64 kbps' },
  { value: '160000', label: '160 kbps' },
];

const DEFAULT_VOLC_TEST_TEXT = '你好，这是一条豆包语音合成测试。';

function formatMultiplier(rate: number): string {
  const ratio = (1 + rate / 100).toFixed(2).replace(/\.?0+$/, '');
  return `${rate > 0 ? `+${rate}` : rate}（${ratio}x）`;
}

function voiceBadgeTone(voice: VolcVoiceItem): SelectBadgeTone {
  if (voice.ready === true) return 'ready';
  if (voice.status === 1) return 'pending';
  if (voice.status === 0 || voice.status === 3) return 'bad';
  return 'neutral';
}

export function SettingsDialog() {
  const open = useWorkbench((s) => s.settingsOpen);
  const setOpen = useWorkbench((s) => s.setSettingsOpen);
  const settings = useWorkbench((s) => s.settings);
  const liveUsage = useWorkbench((s) => s.project?.config.usage);
  const saveSettings = useWorkbench((s) => s.saveSettings);
  const resetUsage = useWorkbench((s) => s.resetUsage);
  const uploadVoice = useWorkbench((s) => s.uploadVoice);
  const removeVoice = useWorkbench((s) => s.removeVoice);
  const addVolcVoice = useWorkbench((s) => s.addVolcVoice);
  const queryVolcVoice = useWorkbench((s) => s.queryVolcVoice);
  const removeVolcVoice = useWorkbench((s) => s.removeVolcVoice);
  const busy = useWorkbench((s) => s.busy === 'settings');

  const [tab, setTab] = useState<SettingsTab>('image');
  const [voiceScope, setVoiceScope] = useState<VoiceLibraryScope>('seed-icl-2.0');
  const [model, setModel] = useState('');
  const [lang, setLang] = useState<'en' | 'zh'>('zh');
  const [size, setSize] = useState('16:9');
  const [key, setKey] = useState('');
  const [limits, setLimits] = useState<Record<LimitKey, string>>({
    concurrency: '',
    maxBatch: '',
  });

  // 语音合成公共与 IndexTTS 状态
  const [audioProvider, setAudioProvider] = useState<AudioProvider>('indextts');
  const [audioBaseUrl, setAudioBaseUrl] = useState('');
  const [inferMode, setInferMode] = useState<AudioInferMode>('普通推理');
  const [health, setHealth] = useState<AudioHealth | null>(null);
  const [checking, setChecking] = useState(false);
  const [uploadingVoice, setUploadingVoice] = useState(false);

  // 豆包语音（火山引擎）状态
  const [volcKey, setVolcKey] = useState('');
  const [volcResourceId, setVolcResourceId] = useState<VolcResourceId>('seed-tts-2.0');
  const [volcSpeaker, setVolcSpeaker] = useState('');
  const [volcModel, setVolcModel] = useState('');
  const [volcFormat, setVolcFormat] = useState<VolcAudioFormat>('mp3');
  const [volcSampleRate, setVolcSampleRate] = useState(24000);
  const [volcBitRate, setVolcBitRate] = useState(160000);
  const [volcSpeechRate, setVolcSpeechRate] = useState(0);
  const [volcLoudnessRate, setVolcLoudnessRate] = useState(0);
  const [volcPitch, setVolcPitch] = useState(0);
  const [volcContextText, setVolcContextText] = useState('');
  const [volcConcurrency, setVolcConcurrency] = useState('3');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [volcTestText, setVolcTestText] = useState(DEFAULT_VOLC_TEST_TEXT);
  const [volcTestResult, setVolcTestResult] = useState<AudioTestResult | null>(null);
  const [testingVolc, setTestingVolc] = useState(false);
  // 破坏性操作走项目自己的确认弹框，不再用 window.confirm（会卡住渲染线程且样式不统一）
  const [confirmKind, setConfirmKind] = useState<'voice' | 'usage' | null>(null);

  const voiceFileRef = useRef<HTMLInputElement>(null);
  const syncedRef = useRef(false);

  const checkAudio = async (url: string) => {
    setChecking(true);
    try {
      const res = await api<AudioHealth>(
        `/api/audio/health?baseUrl=${encodeURIComponent(url.trim())}`,
      );
      setHealth(res);
    } catch (error) {
      setHealth({ ok: false, error: errorMessage(error) });
    } finally {
      setChecking(false);
    }
  };

  const allVolcVoices = settings?.audio.volc?.voices || [];
  const savedVoices = allVolcVoices.filter((item) => item.resourceId === volcResourceId);
  const selectedVoice = savedVoices.find((item) => item.id === volcSpeaker.trim()) || null;
  const effectiveVolcSpeaker = selectedVoice?.id || '';

  const testVolcAudio = async () => {
    if (!effectiveVolcSpeaker) return;
    setTestingVolc(true);
    setVolcTestResult(null);
    try {
      const res = await api<AudioTestResult>('/api/audio/test', {
        method: 'POST',
        body: JSON.stringify({
          provider: 'volcengine',
          apiKey: volcKey.trim(),
          resourceId: volcResourceId,
          speaker: effectiveVolcSpeaker,
          model: volcModel.trim(),
          format: volcFormat,
          sampleRate: volcFormat === 'ogg_opus' ? 48000 : volcSampleRate,
          bitRate: volcBitRate,
          speechRate: volcSpeechRate,
          loudnessRate: volcLoudnessRate,
          pitch: volcPitch,
          contextText: volcContextText.trim(),
          text: volcTestText.trim() || DEFAULT_VOLC_TEST_TEXT,
        }),
      });
      setVolcTestResult(res);
    } catch (error) {
      setVolcTestResult({ ok: false, provider: 'volcengine', error: errorMessage(error) });
    } finally {
      setTestingVolc(false);
    }
  };

  // tab 只在打开瞬间重置；替换参考音色等 settings 更新不能把用户拽回生图页
  useEffect(() => {
    if (!open) {
      setKey('');
      setVolcKey('');
      setVolcTestResult(null);
      setAdvancedOpen(false);
      syncedRef.current = false;
      return;
    }
    setTab('image');
  }, [open]);

  // 打开后设置首次到位时同步一次表单；之后的 settings 变化不再打断当前编辑
  useEffect(() => {
    if (!open || !settings || syncedRef.current) return;
    syncedRef.current = true;
    setModel(settings.imageModel);
    setLang(settings.promptLang);
    setSize(settings.size || '16:9');
    setLimits({
      concurrency: String(settings.concurrency),
      maxBatch: String(settings.maxBatch),
    });
    const nextAudioProvider = settings.audio.provider || 'indextts';
    setAudioProvider(nextAudioProvider);
    setAudioBaseUrl(settings.audio.baseUrl);
    setInferMode(settings.audio.inferMode || '普通推理');
    const volc = settings.audio.volc;
    const nextResourceId = volc?.resourceId || 'seed-tts-2.0';
    if (volc) {
      setVolcResourceId(nextResourceId);
      const voicesForModel = (volc.voices || []).filter((v) => v.resourceId === nextResourceId);
      const matched = voicesForModel.find((v) => v.id === volc.speaker);
      setVolcSpeaker(matched ? matched.id : voicesForModel[0]?.id || '');
      setVolcModel(volc.model || '');
      setVolcFormat(volc.format || 'mp3');
      setVolcSampleRate(volc.sampleRate || 24000);
      setVolcBitRate(volc.bitRate || 160000);
      setVolcSpeechRate(volc.speechRate ?? 0);
      setVolcLoudnessRate(volc.loudnessRate ?? 0);
      setVolcPitch(volc.pitch ?? 0);
      setVolcContextText(volc.contextText || '');
      setVolcConcurrency(String(volc.concurrency || 3));
    }
    setVoiceScope(nextAudioProvider === 'indextts' ? 'indextts' : nextResourceId);
    if (nextAudioProvider === 'indextts') {
      void checkAudio(settings.audio.baseUrl);
    } else {
      setHealth(null);
    }
  }, [open, settings]);

  const pickVoice = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setUploadingVoice(true);
    try {
      await uploadVoice(file);
    } catch {
      // 上传失败由 store 提示，这里只兜住未处理的拒绝
    } finally {
      setUploadingVoice(false);
    }
  };

  const dropVoice = () => setConfirmKind('voice');

  if (!open) return null;

  const parsedLimits = Object.fromEntries(
    LIMIT_FIELDS.map((field) => [
      field.key,
      parseIntInRange(limits[field.key], field.min, field.max),
    ]),
  ) as Record<LimitKey, number | null>;
  const limitsValid = LIMIT_FIELDS.every((field) => parsedLimits[field.key] !== null);

  const dailyCap = settings?.dailyCap ?? 0;
  const used = liveUsage ?? settings?.usage ?? 0;
  const usagePct = dailyCap > 0 ? Math.min(100, Math.round((used / dailyCap) * 100)) : 0;

  const handleResetUsage = () => setConfirmKind('usage');

  const runConfirm = async () => {
    const kind = confirmKind;
    setConfirmKind(null);
    if (kind === 'voice') await removeVoice();
    else if (kind === 'usage') await resetUsage();
  };

  const close = () => {
    if (busy) return;
    setOpen(false);
  };

  const connected = settings?.provider === 'aiclone' && settings.hasKey;
  const statusText = !settings
    ? '正在读取设置…'
    : settings.provider === 'aiclone'
      ? connected
        ? 'AIClone · Key 已配置'
        : 'AIClone · 未配置 Key'
      : settings.provider === 'openai'
        ? 'OpenAI 兼容端点'
        : '本地占位图 · 保存后切到 AIClone';

  const serviceMode: AudioServiceMode =
    audioProvider === 'indextts' ? 'indextts' : volcResourceId;

  const handleServiceChange = (next: AudioServiceMode) => {
    if (next === 'indextts') {
      setAudioProvider('indextts');
      if (!health) void checkAudio(audioBaseUrl);
      return;
    }
    setAudioProvider('volcengine');
    setVolcResourceId(next);
    const list = allVolcVoices.filter((v) => v.resourceId === next);
    if (!list.some((v) => v.id === volcSpeaker.trim())) {
      setVolcSpeaker(list[0]?.id || '');
    }
  };

  const volcHasKey = Boolean(volcKey.trim() || settings?.audio.volc?.hasKey);
  const volcStatusReady = volcHasKey && Boolean(effectiveVolcSpeaker);
  const volcStatusText = !volcHasKey
    ? '豆包语音 · 未配置 API Key'
    : !effectiveVolcSpeaker
      ? '豆包语音 · 请先从音色库选择音色'
      : `豆包语音 · 已就绪`;

  const hasToneAdjust = volcSpeechRate !== 0 || volcLoudnessRate !== 0 || volcPitch !== 0;

  const openVoiceLibrary = (scope: VoiceLibraryScope) => {
    setVoiceScope(scope);
    setTab('voices');
  };

  const voiceSelectOptions: SelectOption<string>[] = savedVoices.map((voice) => ({
    value: voice.id,
    label: voice.label || voice.id,
    sub: voice.label && voice.label !== voice.id ? voice.id : undefined,
    badge: voice.statusLabel || undefined,
    badgeTone: voice.statusLabel ? voiceBadgeTone(voice) : undefined,
  }));

  const parsedVolcConcurrency = parseIntInRange(volcConcurrency, 1, 8);
  const volcConcurrencyValid = parsedVolcConcurrency !== null;

  const advancedSummary = [
    volcFormat === 'ogg_opus' ? 'OGG Opus' : 'MP3',
    `${((volcFormat === 'ogg_opus' ? 48000 : volcSampleRate) / 1000).toFixed(1).replace(/\.0$/, '')} kHz`,
    `${Math.round(volcBitRate / 1000)} kbps`,
    `${parsedVolcConcurrency ?? 3} 并发`,
    volcResourceId === 'seed-icl-2.0' && volcModel.trim() ? volcModel.trim() : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const submit = async () => {
    if (!settings || !model || !limitsValid || !volcConcurrencyValid) return;
    const patch: SettingsPatch = {
      provider: 'aiclone',
      imageModel: model,
      promptLang: lang,
      imageSize: size,
      concurrency: parsedLimits.concurrency!,
      maxBatch: parsedLimits.maxBatch!,
      audioProvider,
      audioBaseUrl: audioBaseUrl.trim(),
      audioInferMode: inferMode,
      volcResourceId,
      volcModel: volcModel.trim(),
      volcFormat,
      volcSampleRate: volcFormat === 'ogg_opus' ? 48000 : volcSampleRate,
      volcBitRate,
      volcSpeechRate,
      volcLoudnessRate,
      volcPitch,
      volcContextText: volcContextText.trim(),
      volcConcurrency: parsedVolcConcurrency!,
    };
    if (key.trim()) patch.apiKey = key.trim();
    if (volcKey.trim()) patch.volcApiKey = volcKey.trim();
    if (effectiveVolcSpeaker) patch.volcSpeaker = effectiveVolcSpeaker;
    const ok = await saveSettings(patch);
    if (ok) setOpen(false);
  };

  const totalSavedVolcVoices = allVolcVoices.length;

  return (
    <Modal
      title="系统设置"
      size="lg"
      className="settings-modal"
      onClose={close}
      closeDisabled={busy}
      footer={
        <>
          <Button type="button" onClick={close}>
            取消
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={busy || !settings || !model || !limitsValid || !volcConcurrencyValid}
            onClick={() => void submit()}
          >
            {busy ? '保存中…' : '保存'}
          </Button>
        </>
      }
    >
      <div className="settings-layout">
        <nav
          className="settings-nav"
          role="tablist"
          aria-label="设置分类"
          aria-orientation="vertical"
        >
          {TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`settings-tab-${id}`}
              aria-selected={tab === id}
              aria-controls="settings-panel"
              className={`settings-nav-item ${tab === id ? 'on' : ''}`}
              onClick={() => {
                if (id === 'voices') {
                  setVoiceScope(audioProvider === 'indextts' ? 'indextts' : volcResourceId);
                }
                setTab(id);
              }}
            >
              <Icon size={14} />
              <span>{label}</span>
              {id === 'voices' && totalSavedVolcVoices > 0 && (
                <span className="settings-nav-count">{totalSavedVolcVoices}</span>
              )}
            </button>
          ))}
        </nav>

        <div
          className="settings-panel"
          id="settings-panel"
          role="tabpanel"
          aria-labelledby={`settings-tab-${tab}`}
        >
          {tab === 'image' ? (
            <>
              <div className="settings-status">
                <span className={`settings-dot ${connected ? 'on' : ''}`} />
                <span>{statusText}</span>
                {settings?.hasKey && settings.keyHint && (
                  <span className="settings-key">{settings.keyHint}</span>
                )}
              </div>

              <div className="settings-section">
                <div className="settings-label">默认生图模型</div>
                <div className="model-list">
                  {(settings?.models || []).map((option) => (
                    <Button
                      key={option.id}
                      type="button"
                      className={`model-option ${model === option.id ? 'on' : ''}`}
                      onClick={() => setModel(option.id)}
                    >
                      <span className="model-radio" />
                      <span className="model-main">
                        <b>{option.label}</b>
                        {option.note && <small>{option.note}</small>}
                      </span>
                      <span className="model-id">{option.id}</span>
                    </Button>
                  ))}
                </div>
              </div>

              <div className="settings-section">
                <div className="settings-label">生图比例</div>
                <Segmented
                  block
                  label="生图比例"
                  options={SIZE_OPTIONS}
                  value={size}
                  onChange={setSize}
                />
                <p className="settings-hint">
                  切换比例后，已有镜头会标记为配置已变化，重新生成才会使用新比例。
                </p>
              </div>

              <div className="settings-section">
                <div className="settings-label">送模型提示词</div>
                <Segmented
                  block
                  label="送模型提示词"
                  options={LANG_OPTIONS}
                  value={lang}
                  onChange={setLang}
                />
                <p className="settings-hint">
                  {lang === 'zh'
                    ? '发送中文提示词与负面词。'
                    : '发送英文提示词；英文列缺少画风约束时可能偏离。'}
                </p>
              </div>

              <div className="settings-section">
                <div className="settings-label">生成限制</div>
                <div className="usage-card">
                  <div className="usage-head">
                    <span className="usage-title">今日全局生图用量</span>
                    <span className="usage-right">
                      <span className="usage-count">
                        <b>{used}</b>
                        <span className="usage-sep">/</span>
                        {dailyCap} 张
                      </span>
                      {dailyCap > 0 && used >= dailyCap && (
                        <Button
                          type="button"
                          className="usage-reset"
                          title="重置今日全局用量"
                          onClick={handleResetUsage}
                        >
                          <RotateCcw size={11} />
                          重置
                        </Button>
                      )}
                    </span>
                  </div>
                  <div
                    className={`usage-bar${usagePct >= 100 ? ' full' : usagePct >= 80 ? ' near' : ''}`}
                    role="progressbar"
                    aria-label="今日全局生图用量"
                    aria-valuemin={0}
                    aria-valuemax={dailyCap || undefined}
                    aria-valuenow={dailyCap > 0 ? Math.min(used, dailyCap) : used}
                  >
                    <i style={{ width: `${usagePct}%` }} />
                  </div>
                </div>
                <div className="limit-grid">
                  {LIMIT_FIELDS.map((field) => {
                    const invalid = parsedLimits[field.key] === null;
                    return (
                      <label key={field.key} className={`limit-field ${invalid ? 'invalid' : ''}`}>
                        <span>
                          {field.label}
                          <span className="limit-range">
                            （{field.min}–{field.max}）
                          </span>
                        </span>
                        <input
                          type="number"
                          inputMode="numeric"
                          min={field.min}
                          max={field.max}
                          step={1}
                          value={limits[field.key]}
                          aria-invalid={invalid || undefined}
                          onChange={(event) =>
                            setLimits((prev) => ({ ...prev, [field.key]: event.target.value }))
                          }
                        />
                      </label>
                    );
                  })}
                </div>
              </div>

              <label className="field">
                <span>
                  AIClone API Key
                  <span className="settings-title-note">（仅保存在本机服务端）</span>
                </span>
                <input
                  type="password"
                  name="aiclone-api-key"
                  autoComplete="new-password"
                  spellCheck={false}
                  value={key}
                  placeholder={settings?.hasKey ? '已配置，留空则保持不变' : 'sk_...'}
                  onChange={(event) => setKey(event.target.value)}
                />
              </label>
            </>
          ) : tab === 'audio' ? (
            <>
              <div className="settings-section">
                <div className="settings-label">语音服务</div>
                <Segmented
                  block
                  label="语音服务"
                  options={AUDIO_SERVICE_OPTIONS}
                  value={serviceMode}
                  onChange={handleServiceChange}
                />
              </div>

              {audioProvider === 'indextts' ? (
                <>
                  <div className="settings-section">
                    <div className="settings-label">IndexTTS 服务</div>
                    <div className="audio-url-row">
                      <input
                        type="text"
                        spellCheck={false}
                        value={audioBaseUrl}
                        placeholder="http://127.0.0.1:7860"
                        onChange={(event) => {
                          setAudioBaseUrl(event.target.value);
                          setHealth(null);
                        }}
                      />
                      <Button
                        type="button"
                        className="audio-test"
                        disabled={checking}
                        onClick={() => void checkAudio(audioBaseUrl)}
                      >
                        {checking ? '检测中…' : '测试连接'}
                      </Button>
                    </div>
                    <div
                      className={`audio-health ${health?.ok ? 'on' : health ? 'off' : ''}`}
                      title={health?.error || undefined}
                    >
                      <span className={`settings-dot ${health?.ok ? 'on' : ''}`} />
                      <span>
                        {checking
                          ? '正在检测…'
                          : !health
                            ? '尚未检测'
                            : health.ok
                              ? `已连接 · ${health.title || 'IndexTTS'}${health.version ? ` ${health.version}` : ''}`
                              : `连接失败：${health.error || '未知错误'}`}
                      </span>
                    </div>
                  </div>

                  <div className="settings-section">
                    <div className="settings-label">推理模式</div>
                    <Segmented
                      block
                      label="推理模式"
                      options={INFER_OPTIONS}
                      value={inferMode}
                      onChange={setInferMode}
                    />
                  </div>

                  <div className="settings-section">
                    <div className="settings-label-row">
                      <span className="settings-label">参考音色</span>
                      <button
                        type="button"
                        className="settings-inline-link"
                        onClick={() => openVoiceLibrary('indextts')}
                      >
                        管理音色库
                      </button>
                    </div>
                    <div className="settings-summary-card">
                      <span
                        className={`settings-dot ${settings?.audio.hasVoice ? 'on' : ''}`}
                      />
                      <span className="settings-summary-text">
                        {settings?.audio.hasVoice
                          ? `${settings.audio.voiceName || '参考音色'}${
                              settings.audio.voiceDurationSec != null
                                ? ` · ${settings.audio.voiceDurationSec.toFixed(2)}s`
                                : ''
                            }`
                          : '尚未上传参考音频'}
                      </span>
                      <Button
                        type="button"
                        className="settings-summary-btn"
                        onClick={() => openVoiceLibrary('indextts')}
                      >
                        {settings?.audio.hasVoice ? '替换 / 试听' : '去上传'}
                      </Button>
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="settings-status">
                    <span className={`settings-dot ${volcStatusReady ? 'on' : ''}`} />
                    <span>{volcStatusText}</span>
                    {settings?.audio.volc?.hasKey && settings.audio.volc.keyHint && (
                      <span className="settings-key">{settings.audio.volc.keyHint}</span>
                    )}
                  </div>

                  <div className="settings-section">
                    <label className="field">
                      <span>
                        API Key
                        <span className="settings-title-note">（仅保存在本机服务端）</span>
                      </span>
                      <input
                        type="password"
                        name="volc-tts-api-key"
                        autoComplete="new-password"
                        spellCheck={false}
                        value={volcKey}
                        placeholder={
                          settings?.audio.volc?.hasKey
                            ? '已配置，留空则保持不变'
                            : '填写火山引擎 X-Api-Key'
                        }
                        onChange={(event) => setVolcKey(event.target.value)}
                      />
                    </label>
                  </div>

                  <div className="settings-section">
                    <div className="settings-label-row">
                      <span className="settings-label">
                        默认音色
                        <span className="settings-title-note">（从音色库选择）</span>
                      </span>
                      <button
                        type="button"
                        className="settings-inline-link"
                        onClick={() => openVoiceLibrary(volcResourceId)}
                      >
                        管理音色库（{savedVoices.length}）
                      </button>
                    </div>

                    {savedVoices.length > 0 ? (
                      <Select
                        label="默认音色"
                        value={effectiveVolcSpeaker}
                        options={voiceSelectOptions}
                        placeholder="请选择音色"
                        onChange={setVolcSpeaker}
                      />
                    ) : (
                      <button
                        type="button"
                        className="volc-empty-trigger"
                        onClick={() => openVoiceLibrary(volcResourceId)}
                      >
                        <Plus size={13} />
                        <span>音色库为空，点击前往添加音色</span>
                      </button>
                    )}
                  </div>

                  <div className="settings-section">
                    <div className="settings-label-row">
                      <span className="settings-label">语音调节</span>
                      {hasToneAdjust && (
                        <button
                          type="button"
                          className="settings-inline-link"
                          onClick={() => {
                            setVolcSpeechRate(0);
                            setVolcLoudnessRate(0);
                            setVolcPitch(0);
                          }}
                        >
                          恢复默认
                        </button>
                      )}
                    </div>
                    <div className="volc-sliders">
                      <div className="volc-slider-row">
                        <div className="volc-slider-head">
                          <span>语速</span>
                          <span className="volc-slider-val">
                            {formatMultiplier(volcSpeechRate)}
                          </span>
                        </div>
                        <Slider
                          label="语速"
                          min={-50}
                          max={100}
                          step={5}
                          keyStep={5}
                          value={volcSpeechRate}
                          formatValue={formatMultiplier}
                          onChange={setVolcSpeechRate}
                        />
                      </div>

                      <div className="volc-slider-row">
                        <div className="volc-slider-head">
                          <span>音量</span>
                          <span className="volc-slider-val">
                            {formatMultiplier(volcLoudnessRate)}
                          </span>
                        </div>
                        <Slider
                          label="音量"
                          min={-50}
                          max={100}
                          step={5}
                          keyStep={5}
                          value={volcLoudnessRate}
                          formatValue={formatMultiplier}
                          onChange={setVolcLoudnessRate}
                        />
                      </div>

                      <div className="volc-slider-row">
                        <div className="volc-slider-head">
                          <span>音调</span>
                          <span className="volc-slider-val">
                            {volcPitch > 0 ? `+${volcPitch}` : volcPitch}
                          </span>
                        </div>
                        <Slider
                          label="音调"
                          min={-12}
                          max={12}
                          step={1}
                          keyStep={1}
                          value={volcPitch}
                          formatValue={(v) => (v > 0 ? `+${v}` : String(v))}
                          onChange={setVolcPitch}
                        />
                      </div>
                    </div>
                  </div>

                  {volcResourceId === 'seed-tts-2.0' && (
                    <div className="settings-section">
                      <label className="field">
                        <span>
                          默认语音指令
                          <span className="settings-title-note">（选填，不计费）</span>
                        </span>
                        <input
                          type="text"
                          autoComplete="off"
                          spellCheck={false}
                          value={volcContextText}
                          placeholder="例如：用自然亲切的口吻讲述，语速平稳"
                          onChange={(event) => setVolcContextText(event.target.value)}
                        />
                      </label>
                    </div>
                  )}

                  <Collapsible
                    className="settings-collapse"
                    open={advancedOpen}
                    onOpenChange={setAdvancedOpen}
                  >
                    <CollapsibleTrigger className="settings-collapse-trigger">
                      <span>高级音频规格</span>
                      <span className="settings-collapse-meta">{advancedSummary}</span>
                      <ChevronRight size={13} className="settings-collapse-chev" />
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                      <div className="settings-collapse-body">
                        <div className="volc-spec-grid">
                          <div className="volc-spec-item">
                            <span>格式</span>
                            <Segmented
                              block
                              label="音频格式"
                              options={VOLC_FORMAT_OPTIONS}
                              value={volcFormat}
                              onChange={(next) => {
                                setVolcFormat(next);
                                if (next === 'ogg_opus') setVolcSampleRate(48000);
                              }}
                            />
                          </div>
                          <div className="volc-spec-item">
                            <span>采样率</span>
                            <Select
                              label="采样率"
                              size="sm"
                              value={String(volcFormat === 'ogg_opus' ? 48000 : volcSampleRate)}
                              options={VOLC_SAMPLE_RATE_OPTIONS}
                              disabled={volcFormat === 'ogg_opus'}
                              onChange={(val) => setVolcSampleRate(Number(val))}
                            />
                          </div>
                          <div className="volc-spec-item">
                            <span>比特率</span>
                            <Segmented
                              block
                              label="比特率"
                              options={VOLC_BIT_RATE_OPTIONS}
                              value={String(volcBitRate)}
                              onChange={(value) => setVolcBitRate(Number(value))}
                            />
                          </div>
                          <label
                            className={`volc-spec-item limit-field ${!volcConcurrencyValid ? 'invalid' : ''}`}
                          >
                            <span>
                              并发数
                              <span className="settings-title-note">（1–8）</span>
                            </span>
                            <input
                              type="number"
                              inputMode="numeric"
                              min={1}
                              max={8}
                              step={1}
                              value={volcConcurrency}
                              aria-invalid={!volcConcurrencyValid || undefined}
                              onChange={(event) => setVolcConcurrency(event.target.value)}
                            />
                          </label>
                        </div>

                        {volcResourceId === 'seed-icl-2.0' && (
                          <label className="field volc-model-field">
                            <span>
                              复刻模型版本
                              <span className="settings-title-note">（选填，留空默认 seed-tts-2.0-standard）</span>
                            </span>
                            <input
                              type="text"
                              autoComplete="off"
                              spellCheck={false}
                              value={volcModel}
                              placeholder="seed-tts-2.0-standard"
                              onChange={(event) => setVolcModel(event.target.value)}
                            />
                          </label>
                        )}
                      </div>
                    </CollapsibleContent>
                  </Collapsible>

                  <div className="settings-section">
                    <div className="settings-label">
                      测试合成
                      <span className="settings-title-note">（消耗少量字符额度）</span>
                    </div>
                    <div className="audio-url-row">
                      <input
                        type="text"
                        autoComplete="off"
                        spellCheck={false}
                        maxLength={50}
                        value={volcTestText}
                        placeholder={DEFAULT_VOLC_TEST_TEXT}
                        onChange={(event) => setVolcTestText(event.target.value)}
                      />
                      <Button
                        type="button"
                        className="audio-test"
                        disabled={testingVolc || !volcStatusReady}
                        onClick={() => void testVolcAudio()}
                      >
                        {testingVolc ? '合成中…' : '试听'}
                      </Button>
                    </div>
                    {volcTestResult && (
                      <div
                        className={`audio-health ${volcTestResult.ok ? 'on' : 'off'}`}
                        title={volcTestResult.error || volcTestResult.logid || undefined}
                      >
                        <span className={`settings-dot ${volcTestResult.ok ? 'on' : ''}`} />
                        <span>
                          {volcTestResult.ok
                            ? `合成成功 · ${((volcTestResult.bytes || 0) / 1024).toFixed(1)} KB${
                                volcTestResult.textWords != null
                                  ? ` · 计费 ${volcTestResult.textWords} 字`
                                  : ''
                              }`
                            : `测试失败：${volcTestResult.error || '未知错误'}`}
                        </span>
                      </div>
                    )}
                    {volcTestResult?.ok && volcTestResult.audioDataUrl && (
                      <audio
                        className="voice-audio"
                        src={volcTestResult.audioDataUrl}
                        controls
                        autoPlay
                      />
                    )}
                  </div>
                </>
              )}
            </>
          ) : (
            <VoiceLibraryPanel
              scope={voiceScope}
              onScopeChange={setVoiceScope}
              audio={settings?.audio}
              volcSpeaker={volcSpeaker}
              volcResourceId={volcResourceId}
              volcKeyDraft={volcKey}
              volcHasKey={volcHasKey}
              onSelectVolcVoice={(speakerId, resourceId) => {
                setAudioProvider('volcengine');
                setVolcResourceId(resourceId);
                setVolcSpeaker(speakerId);
              }}
              onAddVolcVoice={addVolcVoice}
              onQueryVolcVoice={queryVolcVoice}
              onRemoveVolcVoice={removeVolcVoice}
              uploadingVoice={uploadingVoice}
              voiceFileRef={voiceFileRef}
              onPickVoice={pickVoice}
              onDropVoice={dropVoice}
            />
          )}
        </div>
      </div>
      {confirmKind && (
        <Modal
          title={confirmKind === 'voice' ? '移除参考音色' : '重置今日用量'}
          size="sm"
          onClose={() => setConfirmKind(null)}
          footer={
            <>
              <Button type="button" onClick={() => setConfirmKind(null)}>
                取消
              </Button>
              <Button type="button" variant="primary" onClick={() => void runConfirm()}>
                {confirmKind === 'voice' ? '移除' : '重置'}
              </Button>
            </>
          }
        >
          <p className="settings-confirm-text">
            {confirmKind === 'voice'
              ? '移除当前参考音色？之后需要重新上传才能生成音频。'
              : '重置今日全局用量？所有项目今天已生成的张数都会清零。'}
          </p>
        </Modal>
      )}
    </Modal>
  );
}

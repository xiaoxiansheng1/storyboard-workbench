import { useState, type ChangeEvent, type RefObject } from 'react';
import { AudioLines, Plus, RefreshCw, Trash2, Upload, X } from 'lucide-react';
import type { AudioSettings, VolcResourceId } from '../../types';
import type {
  AddVolcVoicePayload,
  AddVolcVoiceResult,
  QueryVolcVoicePayload,
} from '../../store/settings';
import type { VolcVoiceQueryInfo } from '../../types';
import { Button } from '../common/Button';
import { Segmented } from '../common/Segmented';

export type VoiceLibraryScope = 'seed-icl-2.0' | 'seed-tts-2.0' | 'indextts';

const SCOPE_OPTIONS: { value: VoiceLibraryScope; label: string }[] = [
  { value: 'seed-icl-2.0', label: '豆包复刻 2.0' },
  { value: 'seed-tts-2.0', label: '豆包大模型 2.0' },
  { value: 'indextts', label: 'IndexTTS 参考音色' },
];

interface VoiceLibraryPanelProps {
  scope: VoiceLibraryScope;
  onScopeChange: (next: VoiceLibraryScope) => void;
  audio: AudioSettings | undefined;
  volcSpeaker: string;
  volcResourceId: VolcResourceId;
  volcKeyDraft: string;
  volcHasKey: boolean;
  onSelectVolcVoice: (speakerId: string, resourceId: VolcResourceId) => void;
  onAddVolcVoice: (payload: AddVolcVoicePayload) => Promise<AddVolcVoiceResult | null>;
  onQueryVolcVoice: (payload: QueryVolcVoicePayload) => Promise<VolcVoiceQueryInfo | null>;
  onRemoveVolcVoice: (id: string) => Promise<void>;
  uploadingVoice: boolean;
  voiceFileRef: RefObject<HTMLInputElement>;
  onPickVoice: (event: ChangeEvent<HTMLInputElement>) => Promise<void>;
  onDropVoice: () => void;
}

export function VoiceLibraryPanel({
  scope,
  onScopeChange,
  audio,
  volcSpeaker,
  volcResourceId,
  volcKeyDraft,
  volcHasKey,
  onSelectVolcVoice,
  onAddVolcVoice,
  onQueryVolcVoice,
  onRemoveVolcVoice,
  uploadingVoice,
  voiceFileRef,
  onPickVoice,
  onDropVoice,
}: VoiceLibraryPanelProps) {
  const [newVoiceId, setNewVoiceId] = useState('');
  const [newVoiceLabel, setNewVoiceLabel] = useState('');
  const [newVoiceCustom, setNewVoiceCustom] = useState(false);
  const [addingVoice, setAddingVoice] = useState(false);
  const [queryingVoiceId, setQueryingVoiceId] = useState<string | null>(null);
  const [demoPreview, setDemoPreview] = useState<{
    speakerId: string;
    label: string;
    url: string;
  } | null>(null);

  const isIcl = scope === 'seed-icl-2.0';
  const currentVoices =
    scope === 'indextts'
      ? []
      : (audio?.volc?.voices || []).filter((item) => item.resourceId === scope);

  const handleAdd = async () => {
    if (scope === 'indextts') return;
    const id = newVoiceId.trim();
    if (!id || addingVoice) return;
    setAddingVoice(true);
    try {
      const res = await onAddVolcVoice({
        id,
        label: newVoiceLabel.trim(),
        resourceId: scope,
        isCustom: isIcl && newVoiceCustom,
        verify: isIcl,
        apiKey: volcKeyDraft.trim(),
      });
      if (res) {
        onSelectVolcVoice(res.voice.id, scope);
        setNewVoiceId('');
        setNewVoiceLabel('');
        setNewVoiceCustom(false);
        if (res.demoAudio) {
          setDemoPreview({
            speakerId: res.voice.id,
            label: res.voice.label || res.voice.id,
            url: res.demoAudio,
          });
        }
      }
    } catch {
      // store 动作已经提示过失败，这里只兜住未处理的拒绝
    } finally {
      setAddingVoice(false);
    }
  };

  const handleQuery = async (item: { id: string; label: string; isCustom: boolean }) => {
    if (queryingVoiceId) return;
    setQueryingVoiceId(item.id);
    try {
      const info = await onQueryVolcVoice({
        speakerId: item.id,
        isCustom: item.isCustom,
        apiKey: volcKeyDraft.trim(),
      });
      if (info?.demoAudio) {
        setDemoPreview({
          speakerId: item.id,
          label: item.label || item.id,
          url: info.demoAudio,
        });
      }
    } catch {
      // store 动作已经提示过失败，这里只兜住未处理的拒绝
    } finally {
      setQueryingVoiceId(null);
    }
  };

  const handleRemove = async (id: string) => {
    try {
      await onRemoveVolcVoice(id);
    } catch {
      // 同上：移除失败由 store 提示，不能让它变成未处理拒绝
    }
    if (demoPreview?.speakerId === id) setDemoPreview(null);
  };

  return (
    <>
      <div className="settings-section">
        <div className="settings-label">音色分类</div>
        <Segmented
          block
          label="音色分类"
          options={SCOPE_OPTIONS}
          value={scope}
          onChange={(next) => {
            onScopeChange(next);
            setDemoPreview(null);
          }}
        />
      </div>

      {scope === 'indextts' ? (
        <div className="settings-section">
          <div className="settings-label">
            参考音频
            <span className="settings-title-note">（建议 5–15 秒干净人声）</span>
          </div>
          {audio?.hasVoice ? (
            <div className="voice-box">
              <span className="voice-icon">
                <AudioLines size={16} />
              </span>
              <div className="voice-main">
                <b>{audio.voiceName || '参考音色'}</b>
                <span>
                  {audio.voiceDurationSec != null
                    ? `${audio.voiceDurationSec.toFixed(2)}s · 已就绪`
                    : '已就绪'}
                </span>
              </div>
              <Button
                type="button"
                className="voice-action"
                disabled={uploadingVoice}
                onClick={() => voiceFileRef.current?.click()}
              >
                {uploadingVoice ? '上传中…' : '替换'}
              </Button>
              <Button
                type="button"
                className="voice-remove"
                title="移除参考音色"
                aria-label="移除参考音色"
                onClick={onDropVoice}
              >
                <Trash2 size={13} />
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              block
              className="voice-upload"
              disabled={uploadingVoice}
              onClick={() => voiceFileRef.current?.click()}
            >
              <Upload size={14} />
              {uploadingVoice ? '上传中…' : '上传参考音频'}
            </Button>
          )}
          {audio?.voiceUrl && (
            <audio className="voice-audio" src={audio.voiceUrl} controls preload="metadata" />
          )}
          <input
            ref={voiceFileRef}
            className="file-input"
            type="file"
            accept="audio/*"
            onChange={(event) => void onPickVoice(event)}
          />
        </div>
      ) : (
        <>
          <div className="settings-section">
            <div className="settings-label">
              {isIcl ? '添加复刻音色' : '添加大模型音色'}
              {isIcl && (
                <span className="settings-title-note">（自动查询状态并获取试听）</span>
              )}
            </div>
            <div className="volc-voice-add">
              <input
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={newVoiceId}
                placeholder={isIcl ? '音色 ID（如 S_xxx）' : '音色 ID（如 zh_female_...）'}
                onChange={(event) => setNewVoiceId(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void handleAdd();
                  }
                }}
              />
              <input
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={newVoiceLabel}
                placeholder="备注名（选填）"
                onChange={(event) => setNewVoiceLabel(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void handleAdd();
                  }
                }}
              />
              <Button
                type="button"
                className="volc-voice-add-btn"
                disabled={!newVoiceId.trim() || addingVoice}
                onClick={() => void handleAdd()}
              >
                <Plus size={12} />
                {addingVoice ? '查询中…' : isIcl ? '查询并添加' : '添加'}
              </Button>
            </div>
            {isIcl && (
              <label className="volc-checkbox">
                <input
                  type="checkbox"
                  checked={newVoiceCustom}
                  onChange={(event) => setNewVoiceCustom(event.target.checked)}
                />
                <span>后付费自定义音色（custom_speaker_id）</span>
              </label>
            )}
          </div>

          {demoPreview && (
            <div className="volc-demo-box">
              <div className="volc-demo-head">
                <span>
                  官方试听 · {demoPreview.label}
                  <span className="settings-title-note">（1 小时内有效）</span>
                </span>
                <button
                  type="button"
                  className="volc-demo-close"
                  title="关闭试听"
                  aria-label="关闭试听"
                  onClick={() => setDemoPreview(null)}
                >
                  <X size={12} />
                </button>
              </div>
              <audio className="voice-audio" src={demoPreview.url} controls autoPlay />
            </div>
          )}

          <div className="settings-section">
            <div className="settings-label">
              已保存音色{currentVoices.length ? ` · ${currentVoices.length}` : ''}
              <span className="settings-title-note">（点击设为默认）</span>
            </div>

            {currentVoices.length > 0 ? (
              <div className="volc-voice-list">
                {currentVoices.map((voice) => {
                  const active = voice.id === volcSpeaker.trim() && volcResourceId === scope;
                  const statusTone =
                    voice.ready === true
                      ? 'ready'
                      : voice.status === 1
                        ? 'pending'
                        : voice.status === 0 || voice.status === 3
                          ? 'bad'
                          : '';
                  const refreshing = queryingVoiceId === voice.id;
                  const hasAlias = Boolean(voice.label && voice.label !== voice.id);
                  return (
                    <div key={voice.id} className={`volc-voice-item ${active ? 'on' : ''}`}>
                      <button
                        type="button"
                        className="volc-voice-pick"
                        onClick={() => onSelectVolcVoice(voice.id, scope)}
                        title="设为默认音色"
                      >
                        <span className="model-radio" />
                        <span className="volc-voice-info">
                          <span className="volc-voice-title">
                            <b>{voice.label || voice.id}</b>
                            {active && <span className="volc-badge is-active">默认</span>}
                            {voice.statusLabel && (
                              <span className={`volc-badge ${statusTone}`}>
                                {voice.statusLabel}
                              </span>
                            )}
                            {voice.languageLabel && (
                              <span className="volc-badge">{voice.languageLabel}</span>
                            )}
                            {voice.modelType === 5 && <span className="volc-badge">复刻 2.0</span>}
                            {voice.availableTrainingTimes !== null && (
                              <span className="volc-badge" title="该 speaker_id 剩余复刻次数">
                                剩 {voice.availableTrainingTimes} 次
                              </span>
                            )}
                          </span>
                          {hasAlias && <span className="volc-voice-id">{voice.id}</span>}
                        </span>
                      </button>
                      {isIcl && (
                        <Button
                          type="button"
                          className="volc-voice-icon-btn"
                          disabled={refreshing || !volcHasKey}
                          title={
                            volcHasKey
                              ? '调用 get_voice 刷新状态并试听官方 demo'
                              : '请先在「语音合成」中填写 API Key'
                          }
                          aria-label="刷新状态并试听"
                          onClick={() => void handleQuery(voice)}
                        >
                          <RefreshCw size={12} className={refreshing ? 'is-spinning' : undefined} />
                        </Button>
                      )}
                      <Button
                        type="button"
                        className="volc-voice-icon-btn is-danger"
                        title="从列表移除"
                        aria-label="从列表移除"
                        onClick={() => void handleRemove(voice.id)}
                      >
                        <Trash2 size={12} />
                      </Button>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="volc-voice-empty">
                {isIcl
                  ? '暂无复刻音色，在上方输入 speaker_id 点击「查询并添加」即可保存。'
                  : '暂无常用音色，可将火山引擎音色库中的常用 ID 添加到这里方便下拉选择。'}
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}

import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import {
  ArrowDown,
  ArrowUp,
  FileText,
  Plus,
  SplitSquareHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { useWorkbench } from '../../store';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { Segmented } from '../common/Segmented';
import { Textarea } from '../ui/textarea';
import { parseIntInRange } from '../../utils/number';
import { pad } from '../../utils/format';

type SplitMode = 'line' | 'blank' | 'chars';

interface DraftItem {
  id: string;
  text: string;
}

const CHUNK_MIN = 20;
const CHUNK_MAX = 500;

const SPLIT_OPTIONS: { value: SplitMode; label: string }[] = [
  { value: 'line', label: '按换行' },
  { value: 'blank', label: '按空行' },
  { value: 'chars', label: '按字数' },
];

let draftSeq = 1;
function makeDraft(text = ''): DraftItem {
  draftSeq += 1;
  return { id: `draft-${draftSeq}`, text };
}

function splitByLines(raw: string): string[] {
  return raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function splitByBlankLines(raw: string): string[] {
  return raw
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n+/)
    .map((block) => block.trim())
    .filter(Boolean);
}

export function AudioAddDialog() {
  const open = useWorkbench((s) => s.audioAddOpen);
  const setOpen = useWorkbench((s) => s.setAudioAddOpen);
  const audioConfig = useWorkbench((s) => s.project?.config.audio);
  const createAudioNodes = useWorkbench((s) => s.createAudioNodes);
  const splitAudioText = useWorkbench((s) => s.splitAudioText);
  const batchAudio = useWorkbench((s) => s.batchAudio);
  const selectNode = useWorkbench((s) => s.selectNode);
  const notify = useWorkbench((s) => s.notify);

  const [drafts, setDrafts] = useState<DraftItem[]>(() => [makeDraft()]);
  const [autoGenerate, setAutoGenerate] = useState(false);
  const [creating, setCreating] = useState(false);

  // 批量拆入面板
  const [importOpen, setImportOpen] = useState(false);
  const [rawText, setRawText] = useState('');
  const [fileName, setFileName] = useState('');
  const [splitMode, setSplitMode] = useState<SplitMode>('line');
  const [chunkRaw, setChunkRaw] = useState('80');
  const [splitting, setSplitting] = useState(false);
  const [reading, setReading] = useState(false);

  const fileRef = useRef<HTMLInputElement>(null);
  const inputRefs = useRef(new Map<string, HTMLTextAreaElement>());
  const pendingFocusRef = useRef<string | null>(null);

  useEffect(() => {
    if (open) return;
    setDrafts([makeDraft()]);
    setAutoGenerate(false);
    setCreating(false);
    setImportOpen(false);
    setRawText('');
    setFileName('');
    setSplitMode('line');
    setChunkRaw('80');
    setSplitting(false);
    setReading(false);
    pendingFocusRef.current = null;
  }, [open]);

  useEffect(() => {
    const targetId = pendingFocusRef.current;
    if (!targetId) return;
    pendingFocusRef.current = null;
    const el = inputRefs.current.get(targetId);
    if (el) {
      el.focus();
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [drafts]);

  if (!open) return null;

  const validTexts = drafts.map((item) => item.text.trim()).filter(Boolean);
  const totalChars = validTexts.reduce((sum, item) => sum + item.length, 0);
  const hasAnyContent = validTexts.length > 0;
  const audioReady = Boolean(audioConfig?.ready);
  const chunkChars = parseIntInRange(chunkRaw, CHUNK_MIN, CHUNK_MAX);

  const updateDraft = (id: string, text: string) => {
    setDrafts((prev) => prev.map((item) => (item.id === id ? { ...item, text } : item)));
  };

  const insertDraftAfter = (index?: number) => {
    const next = makeDraft();
    pendingFocusRef.current = next.id;
    setDrafts((prev) => {
      if (index === undefined || index >= prev.length - 1) return [...prev, next];
      return [...prev.slice(0, index + 1), next, ...prev.slice(index + 1)];
    });
  };

  const removeDraft = (id: string) => {
    setDrafts((prev) => {
      if (prev.length <= 1) return [makeDraft()];
      return prev.filter((item) => item.id !== id);
    });
  };

  const moveDraft = (index: number, delta: -1 | 1) => {
    setDrafts((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const splitSingleCardByLines = (id: string) => {
    setDrafts((prev) => {
      const idx = prev.findIndex((item) => item.id === id);
      if (idx < 0) return prev;
      const pieces = splitByLines(prev[idx].text);
      if (pieces.length < 2) return prev;
      const expanded = pieces.map((text) => makeDraft(text));
      return [...prev.slice(0, idx), ...expanded, ...prev.slice(idx + 1)];
    });
  };

  const handleCardKeyDown = (index: number, event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      insertDraftAfter(index);
    }
  };

  const pickFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setReading(true);
    try {
      const content = await file.text();
      setRawText(content);
      setFileName(file.name);
      // 字幕文件默认切到按字数模式，自动走服务端清洗时间轴
      if (/\.(srt|vtt)$/i.test(file.name) || content.includes('-->')) {
        setSplitMode('chars');
      }
    } catch {
      notify('读取文本失败', 'error');
    } finally {
      setReading(false);
    }
  };

  const applySplitImport = async (replace: boolean) => {
    if (!rawText.trim() || splitting) return;
    let chunks: string[] = [];
    if (splitMode === 'line') {
      chunks = splitByLines(rawText);
    } else if (splitMode === 'blank') {
      chunks = splitByBlankLines(rawText);
    } else {
      if (!chunkChars) return;
      setSplitting(true);
      try {
        const res = await splitAudioText(rawText, chunkChars);
        chunks = res?.chunks || [];
      } catch {
        // 拆分失败已经由 store 提示，这里不能让它变成未处理拒绝
        return;
      } finally {
        setSplitting(false);
      }
    }

    if (!chunks.length) {
      notify('没有可拆分的有效文本', 'error');
      return;
    }

    const added = chunks.map((text) => makeDraft(text));
    setDrafts((prev) => {
      const existing = replace ? [] : prev.filter((item) => item.text.trim());
      return [...existing, ...added];
    });
    setImportOpen(false);
    setRawText('');
    setFileName('');
    notify(`已拆入 ${added.length} 条到列表，可直接微调`, 'success');
  };

  const submit = async () => {
    if (!validTexts.length || creating) return;
    setCreating(true);
    try {
      const created = await createAudioNodes(validTexts);
      if (!created.length) return;
      setOpen(false);
      if (created.length === 1) {
        selectNode(created[0].id);
      }
      if (autoGenerate && audioReady) {
        await batchAudio(
          created.map((node) => node.id),
          false,
        );
      } else {
        notify(
          created.length === 1 ? '已新建音频节点' : `已创建 ${created.length} 个音频节点`,
          'success',
        );
      }
    } finally {
      setCreating(false);
    }
  };

  const footer = (
    <>
      <label
        className={`audio-add-autogen${!audioReady ? ' is-disabled' : ''}`}
        title={audioReady ? '创建完成后自动提交到配音队列' : '请先在系统设置中配置语音服务'}
      >
        <input
          type="checkbox"
          checked={audioReady && autoGenerate}
          disabled={!audioReady || creating}
          onChange={(event) => setAutoGenerate(event.target.checked)}
        />
        <span>
          创建后立即生成
          {!audioReady && <span className="audio-add-muted">（未配置语音服务）</span>}
        </span>
      </label>
      <Button type="button" onClick={() => setOpen(false)} disabled={creating}>
        取消
      </Button>
      <Button
        type="button"
        variant="primary"
        disabled={!validTexts.length || creating}
        onClick={() => void submit()}
      >
        {creating
          ? '创建中…'
          : validTexts.length <= 1
            ? '新建音频节点'
            : `创建 ${validTexts.length} 个节点`}
      </Button>
    </>
  );

  return (
    <Modal
      title="添加音频"
      onClose={() => setOpen(false)}
      closeDisabled={creating}
      size="lg"
      className="audio-add-modal"
      footer={footer}
    >
      <div className="audio-add-bar">
        <span className="audio-add-summary">
          共 <b>{validTexts.length}</b> 条 · {totalChars} 字
        </span>
        <div className="audio-add-bar-actions">
          <Button
            type="button"
            className={`audio-add-tool${importOpen ? ' is-on' : ''}`}
            onClick={() => setImportOpen((prev) => !prev)}
          >
            <SplitSquareHorizontal size={12} />
            {importOpen ? '收起拆入' : '长文 / 字幕拆入'}
          </Button>
          {(drafts.length > 1 || hasAnyContent) && (
            <Button
              type="button"
              className="audio-add-tool"
              onClick={() => setDrafts([makeDraft()])}
            >
              清空
            </Button>
          )}
        </div>
      </div>

      {importOpen && (
        <div className="audio-import-box">
          <div className="audio-import-head">
            <span className="audio-import-title">
              批量拆入
              <span className="audio-add-muted">（支持粘贴长文或导入 TXT / SRT / VTT）</span>
            </span>
            <div className="audio-import-head-actions">
              <Button
                type="button"
                className="audio-add-tool"
                disabled={reading}
                onClick={() => fileRef.current?.click()}
              >
                <FileText size={12} />
                {reading ? '读取中…' : fileName || '导入文件'}
              </Button>
              <button
                type="button"
                className="audio-draft-icon"
                title="收起"
                aria-label="收起批量拆入"
                onClick={() => setImportOpen(false)}
              >
                <X size={13} />
              </button>
            </div>
          </div>

          <Textarea
            className="audio-import-area"
            rows={4}
            spellCheck={false}
            placeholder="粘贴整篇台词、多行文案或字幕内容…"
            value={rawText}
            onChange={(event) => {
              setRawText(event.target.value);
              if (fileName) setFileName('');
            }}
          />

          <div className="audio-import-foot">
            <Segmented
              compact
              label="拆分方式"
              value={splitMode}
              options={SPLIT_OPTIONS}
              onChange={setSplitMode}
            />
            {splitMode === 'chars' && (
              <label className={`audio-import-chars${chunkChars === null ? ' invalid' : ''}`}>
                <span>每段</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min={CHUNK_MIN}
                  max={CHUNK_MAX}
                  step={10}
                  value={chunkRaw}
                  onChange={(event) => setChunkRaw(event.target.value)}
                />
                <span>字</span>
              </label>
            )}
            <div className="audio-import-apply">
              {hasAnyContent && (
                <Button
                  type="button"
                  className="audio-add-tool"
                  disabled={!rawText.trim() || (splitMode === 'chars' && !chunkChars) || splitting}
                  onClick={() => void applySplitImport(true)}
                >
                  替换列表
                </Button>
              )}
              <Button
                type="button"
                variant="primary"
                className="audio-add-tool"
                disabled={!rawText.trim() || (splitMode === 'chars' && !chunkChars) || splitting}
                onClick={() => void applySplitImport(false)}
              >
                {splitting ? '拆分中…' : hasAnyContent ? '追加到列表' : '拆入列表'}
              </Button>
            </div>
          </div>
        </div>
      )}

      <div className="audio-draft-list">
        {drafts.map((item, index) => {
          const lineCount = splitByLines(item.text).length;
          return (
            <div key={item.id} className="audio-draft-card">
              <div className="audio-draft-head">
                <span className="audio-draft-no">{pad(index + 1)}</span>
                <span className="audio-draft-len">{item.text.trim().length} 字</span>
                {lineCount >= 2 && (
                  <button
                    type="button"
                    className="audio-draft-split"
                    onClick={() => splitSingleCardByLines(item.id)}
                  >
                    按换行拆为 {lineCount} 条
                  </button>
                )}
                <div className="audio-draft-actions">
                  {drafts.length > 1 && (
                    <>
                      <button
                        type="button"
                        className="audio-draft-icon"
                        disabled={index === 0}
                        title="上移"
                        aria-label="上移"
                        onClick={() => moveDraft(index, -1)}
                      >
                        <ArrowUp size={12} />
                      </button>
                      <button
                        type="button"
                        className="audio-draft-icon"
                        disabled={index === drafts.length - 1}
                        title="下移"
                        aria-label="下移"
                        onClick={() => moveDraft(index, 1)}
                      >
                        <ArrowDown size={12} />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="audio-draft-icon is-danger"
                    title={drafts.length > 1 ? '删除此条' : '清空内容'}
                    aria-label={drafts.length > 1 ? '删除此条' : '清空内容'}
                    onClick={() => removeDraft(item.id)}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
              <Textarea
                ref={(el) => {
                  if (el) inputRefs.current.set(item.id, el);
                  else inputRefs.current.delete(item.id);
                }}
                className="audio-draft-area"
                rows={drafts.length === 1 ? 6 : 4}
                spellCheck={false}
                placeholder="输入配音文字（Ctrl+Enter 快速新增下一条）…"
                value={item.text}
                onChange={(event) => updateDraft(item.id, event.target.value)}
                onKeyDown={(event) => handleCardKeyDown(index, event)}
              />
            </div>
          );
        })}
      </div>

      <button
        type="button"
        className="audio-draft-add"
        onClick={() => insertDraftAfter()}
      >
        <Plus size={13} />
        <span>添加一条音频节点（Ctrl+Enter）</span>
      </button>

      <input
        ref={fileRef}
        className="file-input"
        type="file"
        accept=".txt,.srt,.vtt,text/plain"
        onChange={(event) => void pickFile(event)}
      />
    </Modal>
  );
}

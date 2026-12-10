import { memo, useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Mic, Sparkles, SquareDashedMousePointer, Trash2 } from 'lucide-react';
import { useWorkbench } from '../../store';
import { Button } from '../common/Button';
import { Modal } from '../common/Modal';
import { TaskCenter } from './TaskCenter';

export const SelectionBar = memo(function SelectionBar() {
  const selectedId = useWorkbench((s) => s.selectedId);
  const setBatchOpen = useWorkbench((s) => s.setBatchOpen);
  const clearSelection = useWorkbench((s) => s.clearSelection);
  const batchAudio = useWorkbench((s) => s.batchAudio);
  const deleteNodes = useWorkbench((s) => s.deleteNodes);

  // 只订阅选中数量：拖动期间选中集合不变，选择栏不随每帧重渲染；id 在点击时再取
  const picked = useWorkbench(
    useShallow((s) => {
      let shots = 0;
      let audio = 0;
      for (const node of s.nodes) {
        if (!node.selected) continue;
        if (node.type === 'audio') {
          audio += 1;
        } else {
          shots += 1;
        }
      }
      return { shots, audio };
    }),
  );

  const count = picked.shots + picked.audio;

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // 选择被清空时收起确认弹框
  useEffect(() => {
    if (!count) setConfirmOpen(false);
  }, [count]);

  const confirmDelete = async () => {
    if (deleting) return;
    const ids = useWorkbench
      .getState()
      .nodes.filter((node) => node.selected)
      .map((node) => node.id);
    if (!ids.length) {
      setConfirmOpen(false);
      return;
    }
    setDeleting(true);
    const ok = await deleteNodes(ids);
    setDeleting(false);
    if (ok) setConfirmOpen(false);
  };

  return (
    <div className={`selection-bar ${selectedId ? 'with-inspector' : ''}`} data-selection-bar>
      <TaskCenter />
      <span className="selection-count" aria-live="polite">
        {count ? (
          <>
            已选 {picked.shots > 0 && <b>{picked.shots}</b>}
            {picked.shots > 0 && ' 镜'}
            {picked.shots > 0 && picked.audio > 0 && ' · '}
            {picked.audio > 0 && <b>{picked.audio}</b>}
            {picked.audio > 0 && ' 音频'}
          </>
        ) : (
          '未选择节点'
        )}
      </span>
      <span className="selection-hint">Shift 框选 · Ctrl 加选</span>
      <Button
        variant="icon"
        type="button"
        className="selection-action"
        title="取消选择"
        aria-label="取消选择"
        onClick={clearSelection}
        disabled={!count}
      >
        <SquareDashedMousePointer size={14} />
      </Button>
      {picked.audio > 0 && (
        <Button
          variant="icon"
          type="button"
          className="selection-action"
          title="批量配音"
          aria-label="批量配音"
          onClick={() => {
            const audioIds = useWorkbench
              .getState()
              .nodes.filter((node) => node.selected && node.type === 'audio')
              .map((node) => node.id);
            void batchAudio(audioIds, true);
          }}
        >
          <Mic size={14} />
        </Button>
      )}
      {picked.shots > 0 && (
        <Button
          variant="icon"
          type="button"
          className="selection-action"
          title="批量生成"
          aria-label="批量生成"
          onClick={() => setBatchOpen(true)}
        >
          <Sparkles size={14} />
        </Button>
      )}
      {count > 0 && (
        <Button
          variant="icon"
          type="button"
          className="selection-action is-danger"
          title="删除所选节点"
          aria-label="删除所选节点"
          aria-haspopup="dialog"
          onClick={() => setConfirmOpen(true)}
        >
          <Trash2 size={14} />
        </Button>
      )}
      {confirmOpen && (
        <Modal
          title="删除节点"
          size="sm"
          closeDisabled={deleting}
          onClose={() => setConfirmOpen(false)}
          footer={
            <>
              <Button type="button" disabled={deleting} onClick={() => setConfirmOpen(false)}>
                取消
              </Button>
              <Button
                type="button"
                className="selection-confirm-danger"
                disabled={deleting}
                aria-busy={deleting || undefined}
                onClick={() => void confirmDelete()}
              >
                {deleting ? '删除中…' : '删除'}
              </Button>
            </>
          }
        >
          <p className="selection-confirm-text">
            确定删除已选的 <b>{count}</b> 个节点？
            <br />
            生成的图片和音频会一并删除，无法恢复。
          </p>
        </Modal>
      )}
    </div>
  );
});

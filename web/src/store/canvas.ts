import type { Edge, Node, NodeChange, EdgeChange, XYPosition } from '@xyflow/react';
import { applyEdgeChanges, applyNodeChanges } from '@xyflow/react';
import { api } from '../api';
import { errorMessage } from '../utils/error';
import type { WorkbenchNodeData } from '../types';
import {
  HISTORY_LIMIT,
  projectBase,
  withAudioNos,
  withPositions,
  type PositionChange,
} from './model';
import type { SliceCreator } from './base';

type RenumberShape = { id: string; position?: { x: number; y: number }; data: { no: number } };

export interface CanvasSlice {
  nodes: Node<WorkbenchNodeData>[];
  edges: Edge[];
  selectedId: string | null;
  undo: PositionChange[][];
  redo: PositionChange[][];
  dragOrigin: Record<string, XYPosition>;

  onNodesChange: (changes: NodeChange<Node<WorkbenchNodeData>>[]) => void;
  onEdgesChange: (changes: EdgeChange[]) => void;
  persistPositions: (ids: string[]) => Promise<void>;
  beginPositionDrag: (ids: string[]) => void;
  commitPositionDrag: () => void;
  undoPositions: () => void;
  redoPositions: () => void;
  selectNode: (id: string | null) => void;
  clearSelection: () => void;
  /** 批量删除镜头与音频节点，成功返回 true */
  deleteNodes: (ids: string[]) => Promise<boolean>;
}

export const createCanvasSlice: SliceCreator<CanvasSlice> = (set, get) => ({
  nodes: [],
  edges: [],
  selectedId: null,
  undo: [],
  redo: [],
  dragOrigin: {},

  onNodesChange: (changes) => {
    set({ nodes: applyNodeChanges(changes, get().nodes) });
  },

  onEdgesChange: (changes) => {
    set({ edges: applyEdgeChanges(changes, get().edges) });
  },

  persistPositions: async (ids) => {
    const nodes = get().nodes;
    const moves: { id: string; position: XYPosition }[] = [];
    for (const id of ids) {
      const node = nodes.find((n) => n.id === id);
      if (node) moves.push({ id, position: { x: node.position.x, y: node.position.y } });
    }
    if (!moves.length) return;
    try {
      await api(`${projectBase(get())}/nodes/positions`, {
        method: 'PATCH',
        body: JSON.stringify({ moves }),
      });
    } catch {
      // 位置保存失败不阻塞拖拽，下次拖动会重试
    }
  },

  beginPositionDrag: (ids) => {
    const origin: Record<string, XYPosition> = {};
    for (const node of get().nodes) {
      if (ids.includes(node.id)) origin[node.id] = { ...node.position };
    }
    set({ dragOrigin: origin });
  },

  commitPositionDrag: () => {
    const { nodes, dragOrigin } = get();
    const changes: PositionChange[] = [];
    for (const [id, from] of Object.entries(dragOrigin)) {
      const node = nodes.find((n) => n.id === id);
      if (!node) continue;
      if (node.position.x === from.x && node.position.y === from.y) continue;
      changes.push({ id, from, to: { ...node.position } });
    }
    set({ dragOrigin: {} });
    if (!changes.length) return;
    set({ undo: [...get().undo, changes].slice(-HISTORY_LIMIT), redo: [] });
    void get().persistPositions(changes.map((change) => change.id));
  },

  undoPositions: () => {
    const { undo, redo, nodes } = get();
    const step = undo[undo.length - 1];
    if (!step) return;
    const positions = Object.fromEntries(step.map((change) => [change.id, change.from]));
    set({
      nodes: withPositions(nodes, positions),
      undo: undo.slice(0, -1),
      redo: [...redo, step].slice(-HISTORY_LIMIT),
    });
    void get().persistPositions(step.map((change) => change.id));
  },

  redoPositions: () => {
    const { undo, redo, nodes } = get();
    const step = redo[redo.length - 1];
    if (!step) return;
    const positions = Object.fromEntries(step.map((change) => [change.id, change.to]));
    set({
      nodes: withPositions(nodes, positions),
      undo: [...undo, step].slice(-HISTORY_LIMIT),
      redo: redo.slice(0, -1),
    });
    void get().persistPositions(step.map((change) => change.id));
  },

  selectNode: (id) => set({ selectedId: id }),

  clearSelection: () =>
    set({
      selectedId: null,
      nodes: get().nodes.map((node) => (node.selected ? { ...node, selected: false } : node)),
    }),

  deleteNodes: async (ids) => {
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) return true;
    try {
      const res = await api<{ removed?: string[]; nodes?: RenumberShape[] }>(
        `${projectBase(get())}/nodes/delete`,
        { method: 'POST', body: JSON.stringify({ ids: unique }) },
      );
      // 服务端删完会重排音频序号并清掉相关连线，这里只同步结果
      const removed = new Set(res.removed?.length ? res.removed : unique);
      const selectedId = get().selectedId;
      set({
        nodes: withAudioNos(
          get().nodes.filter((node) => !removed.has(node.id)),
          res.nodes || [],
        ),
        edges: get().edges.filter((edge) => !removed.has(edge.source) && !removed.has(edge.target)),
        selectedId: selectedId && removed.has(selectedId) ? null : selectedId,
      });
      get().notify(`已删除 ${removed.size} 个节点`, 'success');
      return true;
    } catch (error) {
      get().notify(`删除失败：${errorMessage(error)}`, 'error');
      return false;
    }
  },
});

import fs from 'node:fs';
import path from 'node:path';
import { runProcess } from './utils/process.mjs';

const HISTORY_LIMIT = 20;

// exports 与 audio-exports 共用的合成任务底座：
// 历史记录读写、SSE 广播、finish/ensureAlive、ffmpeg 子进程管理、
// 取消/列表/清理逻辑完全一致；normalizeOptions/collect/process/start 由各自模块实现
export function createExportRunner({
  broadcast,
  projectId,
  type,
  config,
  exportDir,
  historyFile,
  label,
}) {
  fs.mkdirSync(exportDir, { recursive: true });

  let history = loadHistory();
  let active = null;
  let disposed = false;

  function emit(job) {
    if (disposed) return;
    broadcast({ type, projectId, job });
  }

  function loadHistory() {
    try {
      const data = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
      return Array.isArray(data) ? data.slice(0, HISTORY_LIMIT) : [];
    } catch {
      return [];
    }
  }

  function saveHistory() {
    if (disposed) return;
    const tmp = `${historyFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(history.slice(0, HISTORY_LIMIT), null, 2), 'utf8');
    fs.renameSync(tmp, historyFile);
  }

  function removeExportFile(filename) {
    const safe = filename ? path.basename(String(filename)) : '';
    if (!safe || safe === '.' || safe === '..') return;
    try {
      fs.rmSync(path.join(exportDir, safe), { force: true });
    } catch {
      // 文件已被外部移除或占用时忽略
    }
  }

  function finish(run, job) {
    if (run.finished) return;
    run.finished = true;
    job.finishedAt = job.finishedAt || new Date().toISOString();
    if (active === run) active = null;
    if (disposed) return;
    const merged = [job, ...history.filter((item) => item.id !== job.id)];
    const kept = merged.slice(0, HISTORY_LIMIT);
    const evicted = merged.slice(HISTORY_LIMIT);
    const keptNames = new Set(kept.map((item) => item.filename).filter(Boolean));
    for (const old of evicted) {
      if (old.filename && !keptNames.has(old.filename)) {
        removeExportFile(old.filename);
      }
    }
    history = kept;
    saveHistory();
    emit(job);
  }

  function ensureAlive(run) {
    if (disposed) throw new Error('项目已删除');
    if (run.canceled) throw new Error('已取消');
  }

  async function runFfmpeg(run, args, onProgress) {
    const result = await runProcess(
      config.ffmpegPath,
      onProgress ? ['-progress', 'pipe:1', '-nostats', ...args] : args,
      {
        onStdoutLine: onProgress
          ? (line) => {
              const match = /^out_time_us=(\d+)$/.exec(line);
              if (match) onProgress(Number(match[1]) / 1_000_000);
            }
          : null,
        onSpawn: (child) => run.children.add(child),
        onExit: (child) => run.children.delete(child),
      },
    );
    if (result.error) {
      throw new Error(
        result.error.code === 'ENOENT'
          ? `未找到 ffmpeg（${config.ffmpegPath}），请安装后重试或设置 FFMPEG_PATH`
          : result.error.message,
      );
    }
    if (run.canceled) throw new Error('已取消');
    if (result.ok) return;
    throw new Error(
      result.stderr.trim().split(/\r?\n/).slice(-4).join(' ') || `ffmpeg 退出码 ${result.code}`,
    );
  }

  function killChildren(run) {
    for (const child of run.children) child.kill('SIGKILL');
  }

  function cancel(id) {
    if (!active || active.job.id !== id) {
      const error = new Error(`没有正在运行的${label}`);
      error.status = 404;
      throw error;
    }
    if (active.job.status === 'done' || active.job.status === 'error') {
      const error = new Error('任务已结束');
      error.status = 409;
      throw error;
    }
    active.canceled = true;
    active.job.status = 'canceled';
    active.job.stage = '已取消';
    active.job.finishedAt = new Date().toISOString();
    emit(active.job);
    killChildren(active);
    return active.job;
  }

  function list() {
    return { active: active ? active.job : null, jobs: history };
  }

  function get(id) {
    if (active && active.job.id === id) return active.job;
    return history.find((item) => item.id === id) || null;
  }

  function dispose() {
    disposed = true;
    if (active) {
      active.canceled = true;
      killChildren(active);
    }
    active = null;
  }

  return {
    emit,
    finish,
    ensureAlive,
    runFfmpeg,
    killChildren,
    removeExportFile,
    isBusy: () => active !== null,
    begin: (run) => {
      active = run;
    },
    cancel,
    list,
    get,
    dispose,
    isDisposed: () => disposed,
    label,
  };
}

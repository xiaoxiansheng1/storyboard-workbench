import { pruneAssets, saveAsset } from './assets.mjs';
import { audioPeaks, probeAudio } from './video.mjs';
import { createNodeJobQueue } from './job-queue.mjs';
import { emptyAudioRun } from './audio.mjs';
import { roundTo } from './utils/num.mjs';
import { isRetryable } from './utils/retry.mjs';

const FATAL_AUDIO =
  /未配置|未找到|HTTP\s*(400|401|402|403|404)|\[4\d{7}\]|unauthorized|invalid.{0,20}key|文本为空|已删除|不存在/i;
const TRANSIENT_VOLC = /\[5\d{7}\]|限流|rate\s*limit|too\s*many|busy|temporarily/i;

function shouldRetryAudio(error) {
  if (!error) return false;
  if (error.name === 'TimeoutError') return true;
  const text = String(error?.message || error);
  if (FATAL_AUDIO.test(text)) return false;
  return isRetryable(error) || TRANSIENT_VOLC.test(text);
}

function abortableDelay(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('已取消'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('已取消'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function createAudioJobs({
  store,
  config,
  broadcast,
  projectId,
  assetBase = '/assets',
  getProvider,
  getVoice,
  retryDelayMs = 1200,
}) {
  function concurrencyLimit(provider) {
    if (config.audio?.concurrency === 0) return 0;
    if (provider?.name === 'volcengine') {
      return Math.max(1, Math.min(8, Number(config.audio?.volcengine?.concurrency) || 3));
    }
    return Math.max(1, Math.min(4, Number(config.audio?.concurrency) || 1));
  }

  function emit(node) {
    if (queue.isClosed()) return;
    broadcast({ type: 'audio-run', projectId, nodeId: node.id, run: node.data.run });
  }

  const queue = createNodeJobQueue({
    store,
    limit: (nextJob) => concurrencyLimit(nextJob?.provider || getProvider()),
    emit,
    execute: runExecute,
    logTag: '[audio]',
  });

  function signatureFor(node, voice, provider) {
    if (typeof provider?.signatureFor === 'function') {
      return provider.signatureFor({ node, voice });
    }
    return `${node.data.textHash}|indextts|${voice.updatedAt || ''}|${config.audio.baseUrl}`;
  }

  function ensureReady(provider, voice, node = null) {
    if (typeof provider?.validateReady === 'function') {
      provider.validateReady({ voice, node });
      return;
    }
    if (!voice?.exists) {
      const error = new Error('未配置参考音频，请先在「系统设置 → 语音合成」里上传');
      error.status = 400;
      throw error;
    }
  }

  function isSatisfied(node, voice, provider) {
    const run = node.data.run;
    return (
      run.status === 'done' &&
      run.textHash === node.data.textHash &&
      run.signature === signatureFor(node, voice, provider) &&
      run.candidates.length > 0
    );
  }

  function enqueue(nodeIds, options = {}) {
    if (queue.isClosed()) return { queued: 0, skipped: nodeIds.length };
    const voice = getVoice();
    const provider = getProvider();
    const force = Boolean(options.force);
    const eligible = [];
    let skipped = 0;

    if (provider?.requiresVoice !== false) {
      ensureReady(provider, voice);
    }

    for (const id of nodeIds) {
      const node = store.node(id);
      if (!node || node.type !== 'audio') {
        skipped += 1;
        continue;
      }
      if (!String(node.data.text || '').trim()) {
        skipped += 1;
        continue;
      }
      if (queue.busy(id) || node.data.run.status === 'running') {
        skipped += 1;
        continue;
      }
      if (!force && isSatisfied(node, voice, provider)) {
        skipped += 1;
        continue;
      }
      ensureReady(provider, voice, node);
      eligible.push(node);
    }

    let queuedCount = 0;
    for (const node of eligible) {
      queue.markQueued(node, 1, { force, provider });
      queuedCount += 1;
    }

    store.save();
    queue.pump();
    return { queued: queuedCount, skipped };
  }

  async function runExecute(job) {
    if (queue.isClosed()) throw new Error('项目已删除');
    const node = store.node(job.nodeId);
    if (!node) return;
    const data = node.data;
    const run = data.run;
    const voice = getVoice();
    ensureReady(job.provider, voice, node);

    const text = String(data.text || '').trim();
    if (!text) throw new Error('文本为空，无法生成');

    if (run.textHash !== data.textHash) {
      run.candidates = [];
      run.selectedId = null;
      pruneAssets(store.assetsDir, node.id, []);
    }
    run.textHash = data.textHash;
    run.signature = signatureFor(node, voice, job.provider);
    queue.settle(node, { status: 'running', progress: { done: 0, total: 1 } });

    let result;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        result = await job.provider.generate({
          text,
          voice,
          node,
          nodeId: node.id,
          signal: job.controller.signal,
        });
        break;
      } catch (error) {
        if (
          attempt > 0 ||
          job.cancelled ||
          job.controller.signal.aborted ||
          !shouldRetryAudio(error)
        ) {
          throw error;
        }
        await abortableDelay(retryDelayMs, job.controller.signal);
      }
    }
    // 取消或节点已删除时不再落盘，否则删除节点后任务又会把素材目录写回来
    if (job.cancelled || job.controller.signal.aborted) throw new Error('已取消');
    if (!result?.data?.length) throw new Error('语音接口没有返回音频数据');
    if (queue.isClosed()) throw new Error('项目已删除');

    const asset = saveAsset(store.assetsDir, node.id, result, assetBase);
    const filePath = `${store.assetsDir}/${node.id}/${asset.filename}`;
    let durationSec;
    try {
      const meta = await probeAudio(config.ffprobePath, filePath);
      durationSec = roundTo(meta.durationSec, 3);
    } catch (error) {
      throw new Error(`生成的音频无法读取：${error.message}`, { cause: error });
    }
    const peaks = await audioPeaks(config.ffmpegPath, filePath).catch(() => []);

    const candidate = {
      id: asset.id,
      url: asset.url,
      filename: asset.filename,
      durationSec,
      peaks,
      mime: result.mime || 'audio/wav',
      provider: job.provider?.name || 'indextts',
      model: result.meta?.resourceId || job.provider?.model || 'IndexTTS',
      speaker: result.meta?.speaker || null,
      textHash: data.textHash,
      voiceUpdatedAt: job.provider?.requiresVoice === false ? null : voice.updatedAt,
      createdAt: new Date().toISOString(),
    };

    run.candidates.push(candidate);
    run.selectedId = candidate.id;
    queue.settle(node, { status: 'done', progress: { done: 1, total: 1 } });
  }

  function clear(nodeId) {
    const node = store.node(nodeId);
    if (!node || node.type !== 'audio') return null;
    node.data.run = emptyAudioRun();
    node.data.run.textHash = node.data.textHash;
    pruneAssets(store.assetsDir, node.id, []);
    store.save();
    emit(node);
    return node;
  }

  return {
    enqueue,
    clear,
    cancel: queue.cancel,
    cancelAll: queue.cancelAll,
    refresh: queue.pump,
    close: queue.close,
  };
}

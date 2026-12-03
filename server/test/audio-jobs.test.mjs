import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAudioJobs } from '../audio-jobs.mjs';
import { createVolcengineTTSProvider } from '../providers/volcengine-tts.mjs';
import { ProjectManager } from '../projects.mjs';

const VOICE = { exists: true, updatedAt: 'voice-1' };

function makeJobs({ voice = VOICE, provider = {}, config, nodeOverrides = {} } = {}) {
  const node = {
    id: 'audio-01',
    type: 'audio',
    data: {
      text: '第一句。',
      textHash: 'hash-1',
      speaker: '',
      contextText: '',
      run: {
        status: 'done',
        candidates: [{ id: 'c1' }],
        selectedId: 'c1',
        error: null,
        textHash: 'hash-1',
        signature: `hash-1|indextts|${voice.updatedAt || ''}|http://tts`,
        progress: null,
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      ...nodeOverrides,
    },
  };
  const store = {
    node: (id) => (id === node.id ? node : null),
    save() {},
  };
  const jobs = createAudioJobs({
    store,
    config: config || { audio: { concurrency: 0, baseUrl: 'http://tts' } },
    broadcast() {},
    projectId: 'p1',
    getProvider: () => provider,
    getVoice: () => voice,
  });
  return { node, jobs };
}

test('批量配音默认跳过已生成且签名一致的节点', () => {
  const { jobs } = makeJobs();
  assert.deepEqual(jobs.enqueue(['audio-01']), { queued: 0, skipped: 1 });
  jobs.close();
});

test('force 时批量配音会重新入队已生成的节点', () => {
  const { node, jobs } = makeJobs();
  assert.deepEqual(jobs.enqueue(['audio-01'], { force: true }), { queued: 1, skipped: 0 });
  assert.equal(node.data.run.status, 'queued');
  assert.deepEqual(node.data.run.progress, { done: 0, total: 1 });
  jobs.close();
});

test('没有参考音频时拒绝批量配音', () => {
  const { jobs } = makeJobs({ voice: { exists: false, updatedAt: null } });
  assert.throws(() => jobs.enqueue(['audio-01'], { force: true }), /未配置参考音频/);
  jobs.close();
});

test('豆包语音无需本地参考音频即可入队，且修改节点覆盖音色后自动重新入队', () => {
  const config = {
    audio: {
      concurrency: 0,
      provider: 'volcengine',
      volcengine: {
        endpoint: 'https://openspeech.bytedance.com/api/v3/tts/unidirectional',
        apiKey: 'volc-key',
        resourceId: 'seed-tts-2.0',
        speaker: 'zh_female_vv_uranus_bigtts',
        model: '',
        format: 'mp3',
        sampleRate: 24000,
        bitRate: 160000,
        speechRate: 0,
        loudnessRate: 0,
        pitch: 0,
        contextText: '',
        timeoutMs: 30000,
      },
    },
  };
  const provider = createVolcengineTTSProvider(config);
  const { node, jobs } = makeJobs({
    voice: { exists: false, updatedAt: null },
    provider,
    config,
  });

  // 签名来自旧 IndexTTS，切到豆包语音后即使 force=false 也会重新入队
  assert.deepEqual(jobs.enqueue(['audio-01']), { queued: 1, skipped: 0 });
  assert.equal(node.data.run.status, 'queued');

  // 模拟已完成并签名一致 -> 跳过
  jobs.cancel('audio-01');
  node.data.run.status = 'done';
  node.data.run.signature = provider.signatureFor({ node });
  assert.deepEqual(jobs.enqueue(['audio-01']), { queued: 0, skipped: 1 });

  // 修改单节点覆盖音色 -> 签名变化 -> 重新入队
  node.data.speaker = 'zh_male_other_bigtts';
  assert.deepEqual(jobs.enqueue(['audio-01']), { queued: 1, skipped: 0 });
  jobs.close();
});

test('豆包语音缺少 API Key 时拒绝入队', () => {
  const config = {
    audio: {
      concurrency: 0,
      provider: 'volcengine',
      volcengine: {
        apiKey: '',
        resourceId: 'seed-tts-2.0',
        speaker: 'zh_female_vv_uranus_bigtts',
      },
    },
  };
  const provider = createVolcengineTTSProvider(config);
  const { jobs } = makeJobs({
    voice: { exists: false, updatedAt: null },
    provider,
    config,
  });

  assert.throws(() => jobs.enqueue(['audio-01'], { force: true }), /未配置豆包语音 API Key/);
  jobs.close();
});

test('豆包语音支持多并发调度且临时网络错误自动重试一次', async () => {
  const nodes = new Map(
    ['a1', 'a2', 'a3'].map((id) => [
      id,
      {
        id,
        type: 'audio',
        data: {
          text: `文本-${id}`,
          textHash: `h-${id}`,
          speaker: '',
          contextText: '',
          run: {
            status: 'idle',
            candidates: [],
            selectedId: null,
            error: null,
            textHash: '',
            signature: '',
            progress: null,
            updatedAt: '',
          },
        },
      },
    ]),
  );

  let inFlight = 0;
  let peakConcurrency = 0;
  const attempts = new Map();
  let doneCount = 0;
  let resolveAll;
  const allFinished = new Promise((resolve) => {
    resolveAll = resolve;
  });

  const provider = {
    name: 'volcengine',
    model: 'seed-tts-2.0',
    requiresVoice: false,
    validateReady() {},
    signatureFor: ({ node }) => `${node.data.textHash}|volc`,
    async generate({ nodeId }) {
      inFlight += 1;
      peakConcurrency = Math.max(peakConcurrency, inFlight);
      const count = (attempts.get(nodeId) || 0) + 1;
      attempts.set(nodeId, count);
      await new Promise((r) => setTimeout(r, 25));
      inFlight -= 1;
      if (nodeId === 'a1' && count === 1) {
        throw new Error('豆包语音请求失败 HTTP 429：rate limit');
      }
      // 返回空 Buffer 让测试停在生成重试逻辑后即报错（不依赖真实 ffprobe）
      throw new Error('豆包语音请求失败 HTTP 400：stop-after-verify');
    },
  };

  const jobs = createAudioJobs({
    store: { node: (id) => nodes.get(id) || null, save() {}, assetsDir: os.tmpdir() },
    config: { audio: { concurrency: 1, volcengine: { concurrency: 3 } } },
    broadcast(msg) {
      if (msg.type === 'audio-run' && msg.run.status === 'error') {
        doneCount += 1;
        if (doneCount === 3) resolveAll();
      }
    },
    projectId: 'p1',
    getProvider: () => provider,
    getVoice: () => ({ exists: false, updatedAt: null }),
    retryDelayMs: 5,
  });

  const enqueued = jobs.enqueue(['a1', 'a2', 'a3'], { force: true });
  assert.deepEqual(enqueued, { queued: 3, skipped: 0 });
  await allFinished;

  // 三个任务同时在飞，峰值并发达到 3
  assert.equal(peakConcurrency, 3);
  // a1 遇到 429 自动重试了一次，a2/a3 遇到 400 致命错误不重试
  assert.equal(attempts.get('a1'), 2);
  assert.equal(attempts.get('a2'), 1);
  assert.equal(attempts.get('a3'), 1);
  jobs.close();
});

test('ProjectManager.trashSummary 与 emptyTrash 准确统计并清理回收站', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbw-trash-'));
  try {
    const pm = new ProjectManager({
      dataDir: dir,
      config: { dataDir: dir },
      getProvider: () => ({}),
      getAudioProvider: () => ({}),
      getVoice: () => ({ exists: false }),
      broadcast() {},
      usage: { count: () => 0 },
    });
    const created = pm.create('待删除项目');
    assert.deepEqual(pm.trashSummary(), { count: 0, bytes: 0 });

    pm.remove(created.id);
    const before = pm.trashSummary();
    assert.equal(before.count, 1);
    assert.ok(before.bytes > 0);

    const emptied = pm.emptyTrash();
    assert.equal(emptied.removed, 1);
    assert.equal(emptied.freedBytes, before.bytes);
    assert.deepEqual(pm.trashSummary(), { count: 0, bytes: 0 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

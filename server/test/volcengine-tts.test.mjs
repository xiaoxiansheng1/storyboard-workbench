import assert from 'node:assert/strict';
import test from 'node:test';
import {
  VOLC_DEFAULT_ENDPOINT,
  VOLC_GET_VOICE_ENDPOINT,
  buildGetVoiceRequest,
  buildVolcengineRequest,
  createVolcengineTTSProvider,
} from '../providers/volcengine-tts.mjs';
import { normalizeVolcVoices } from '../settings.mjs';

function streamFromChunks(chunks) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

function makeConfig(overrides = {}) {
  return {
    audio: {
      provider: 'volcengine',
      volcengine: {
        endpoint: VOLC_DEFAULT_ENDPOINT,
        apiKey: 'test-volc-key',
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
        ...overrides,
      },
    },
  };
}

test('buildVolcengineRequest 按文档规范构造请求头、audio_params 与 JSON 序列化 additions', () => {
  const req = buildVolcengineRequest('你好，测试。', {
    apiKey: 'k-123',
    resourceId: 'seed-tts-2.0',
    speaker: 'zh_female_vv_uranus_bigtts',
    model: 'seed-tts-2.0-standard',
    format: 'mp3',
    sampleRate: 24000,
    bitRate: 160000,
    speechRate: 20,
    loudnessRate: -10,
    pitch: 3,
    contextText: '用温和的语气说',
  });

  assert.equal(req.headers['X-Api-Key'], 'k-123');
  assert.equal(req.headers['X-Api-Resource-Id'], 'seed-tts-2.0');
  assert.equal(req.headers['X-Control-Require-Usage-Tokens-Return'], '*');
  assert.ok(req.headers['X-Api-Request-Id']);
  assert.equal(req.body.req_params.text, '你好，测试。');
  assert.equal(req.body.req_params.speaker, 'zh_female_vv_uranus_bigtts');
  assert.equal('model' in req.body.req_params, false);
  assert.deepEqual(req.body.req_params.audio_params, {
    format: 'mp3',
    sample_rate: 24000,
    bit_rate: 160000,
    speech_rate: 20,
    loudness_rate: -10,
    enable_subtitle: false,
  });
  assert.equal(typeof req.body.req_params.additions, 'string');
  assert.deepEqual(JSON.parse(req.body.req_params.additions), {
    post_process: { pitch: 3 },
    context_texts: ['用温和的语气说'],
  });
});

test('seed-icl-2.0 模式下支持 model 且忽略 context_texts', () => {
  const req = buildVolcengineRequest('复刻测试', {
    apiKey: 'k-123',
    resourceId: 'seed-icl-2.0',
    speaker: 'S_clone_voice_01',
    model: 'seed-tts-2.0-standard',
    format: 'ogg_opus',
    sampleRate: 48000,
    bitRate: 64000,
    speechRate: 0,
    loudnessRate: 0,
    pitch: 0,
    contextText: '这条指令应被忽略',
  });

  assert.equal(req.headers['X-Api-Resource-Id'], 'seed-icl-2.0');
  assert.equal(req.body.req_params.model, 'seed-tts-2.0-standard');
  assert.equal(req.body.req_params.audio_params.sample_rate, 48000);
  assert.equal('additions' in req.body.req_params, false);
});

test('流式 Chunked JSON 跨分片拼接 base64 音频并在 code=20000000 结束', async () => {
  const part1 = Buffer.from('ID3-part-one-');
  const part2 = Buffer.from('part-two-end');
  const line1 = JSON.stringify({ code: 0, message: 'OK', data: part1.toString('base64') });
  const line2 = JSON.stringify({ code: 0, message: 'OK', data: part2.toString('base64') });
  const line3 = JSON.stringify({ code: 20000000, message: 'OK', data: null, usage: { text_words: 8 } });
  const fullStream = `${line1}\n${line2}\n${line3}\n`;
  // 故意把一行 JSON 切成两段网络 chunk 验证行缓冲逻辑
  const splitAt = Math.floor(line1.length / 2);

  let capturedUrl = '';
  let capturedBody = null;
  let capturedHeaders = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    capturedUrl = String(url);
    capturedHeaders = init.headers;
    capturedBody = JSON.parse(init.body);
    return new Response(
      streamFromChunks([fullStream.slice(0, splitAt), fullStream.slice(splitAt)]),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'X-Tt-Logid': 'log-abc-123' },
      },
    );
  };

  try {
    const provider = createVolcengineTTSProvider(makeConfig());
    // 节点上残留的老字段（speaker / contextText）应被忽略，参数全部来自全局配置
    const node = {
      data: {
        textHash: 'h1',
        speaker: 'zh_male_node_override',
        contextText: '更低沉缓慢地朗读',
      },
    };
    const result = await provider.generate({ text: '你好，世界。', node });

    assert.equal(capturedUrl, VOLC_DEFAULT_ENDPOINT);
    assert.equal(capturedHeaders['X-Api-Key'], 'test-volc-key');
    assert.equal(capturedBody.req_params.speaker, 'zh_female_vv_uranus_bigtts');
    assert.equal('additions' in capturedBody.req_params, false);
    assert.equal(result.mime, 'audio/mpeg');
    assert.equal(result.ext, 'mp3');
    assert.deepEqual(result.data, Buffer.concat([part1, part2]));
    assert.equal(result.meta.speaker, 'zh_female_vv_uranus_bigtts');
    assert.equal(result.meta.textWords, 8);
    assert.equal(result.meta.logid, 'log-abc-123');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('流式响应返回非 0 业务错误码时抛出带 logid 的错误', async () => {
  const errLine = JSON.stringify({ code: 45000001, message: 'invalid speaker' }) + '\n';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(streamFromChunks([errLine]), {
      status: 200,
      headers: { 'X-Tt-Logid': 'log-err-999' },
    });

  try {
    const provider = createVolcengineTTSProvider(makeConfig());
    await assert.rejects(
      () => provider.generate({ text: '测试错误' }),
      /45000001.*invalid speaker.*log-err-999/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('ogg_opus 格式自动锁定采样率为 48000 Hz 且 test() 返回试听 DataURL', async () => {
  const sample = Buffer.from('OggS-fake-opus-payload');
  const lines = [
    JSON.stringify({ code: 0, message: 'OK', data: sample.toString('base64') }),
    JSON.stringify({ code: 20000000, message: 'OK', usage: { text_words: 2 } }),
  ].join('\n');

  let capturedBody = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    capturedBody = JSON.parse(init.body);
    return new Response(streamFromChunks([`${lines}\n`]), {
      status: 200,
      headers: { 'X-Tt-Logid': 'log-test-1' },
    });
  };

  try {
    const provider = createVolcengineTTSProvider(makeConfig({ format: 'ogg_opus', sampleRate: 16000 }));
    const res = await provider.test({ text: '你好' });

    assert.equal(capturedBody.req_params.audio_params.format, 'ogg_opus');
    assert.equal(capturedBody.req_params.audio_params.sample_rate, 48000);
    assert.equal(res.ok, true);
    assert.equal(res.mime, 'audio/ogg');
    assert.equal(res.textWords, 2);
    assert.equal(res.logid, 'log-test-1');
    assert.equal(res.audioDataUrl, `data:audio/ogg;base64,${sample.toString('base64')}`);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('signatureFor 忽略节点级遗留字段，只随全局配置变化', () => {
  const config = makeConfig();
  const provider = createVolcengineTTSProvider(config);
  const baseNode = { data: { textHash: 'h1' } };
  const legacyNode = {
    data: { textHash: 'h1', speaker: 'custom_voice', contextText: '加快语速' },
  };

  const sigBase = provider.signatureFor({ node: baseNode });
  assert.equal(provider.signatureFor({ node: legacyNode }), sigBase);

  config.audio.volcengine.speaker = 'zh_male_other_bigtts';
  const sigSpeaker = provider.signatureFor({ node: baseNode });
  assert.notEqual(sigBase, sigSpeaker);

  config.audio.volcengine.contextText = '加快语速';
  assert.notEqual(sigSpeaker, provider.signatureFor({ node: baseNode }));
});

test('buildGetVoiceRequest 正确区分标准 speaker_id 与后付费 custom_speaker_id', () => {
  const std = buildGetVoiceRequest({ apiKey: 'k-1', speakerId: 'S_abc123' });
  assert.equal(std.headers['X-Api-Key'], 'k-1');
  assert.ok(std.headers['X-Api-Request-Id']);
  assert.deepEqual(std.body, { speaker_id: 'S_abc123' });

  const custom = buildGetVoiceRequest({
    apiKey: 'k-1',
    speakerId: 'custom_speaker_id',
    customSpeakerId: 'custom_zh_001',
  });
  assert.deepEqual(custom.body, {
    speaker_id: 'custom_speaker_id',
    custom_speaker_id: 'custom_zh_001',
  });
});

test('getVoice 解析复刻音色状态、语种、model_type=5 与 demo_audio', async () => {
  let capturedUrl = '';
  let capturedBody = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    capturedUrl = String(url);
    capturedBody = JSON.parse(init.body);
    return new Response(
      JSON.stringify({
        code: 0,
        message: 'OK',
        speaker_id: 'S_clone_01',
        status: 2,
        language: 0,
        available_training_times: 8,
        create_time: 1730000000,
        speaker_status: [
          {
            model_type: 5,
            demo_audio: 'https://example.com/demo.wav',
          },
        ],
      }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'X-Tt-Logid': 'log-voice-1' },
      },
    );
  };

  try {
    const provider = createVolcengineTTSProvider(makeConfig());
    const info = await provider.getVoice({ speakerId: 'S_clone_01' });

    assert.equal(capturedUrl, VOLC_GET_VOICE_ENDPOINT);
    assert.deepEqual(capturedBody, { speaker_id: 'S_clone_01' });
    assert.equal(info.ok, true);
    assert.equal(info.speakerId, 'S_clone_01');
    assert.equal(info.status, 2);
    assert.equal(info.statusLabel, '训练成功');
    assert.equal(info.ready, true);
    assert.equal(info.language, 0);
    assert.equal(info.languageLabel, '中文');
    assert.equal(info.availableTrainingTimes, 8);
    assert.equal(info.modelType, 5);
    assert.equal(info.demoAudio, 'https://example.com/demo.wav');
    assert.equal(info.logid, 'log-voice-1');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('getVoice 接口非 200 时抛出带 X-Tt-Logid 的错误', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ code: 40100001, message: 'invalid api key' }), {
      status: 401,
      headers: { 'X-Tt-Logid': 'log-voice-err' },
    });

  try {
    const provider = createVolcengineTTSProvider(makeConfig());
    await assert.rejects(
      () => provider.getVoice({ speakerId: 'S_clone_01' }),
      /HTTP 401.*invalid api key.*log-voice-err/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('normalizeVolcVoices 去重、裁剪并过滤无效项', () => {
  const list = normalizeVolcVoices([
    { id: '  S_01 ', label: '旁白', resourceId: 'seed-icl-2.0', status: 4, statusLabel: '已激活', ready: true },
    { id: 'S_01', label: '重复项', resourceId: 'seed-icl-2.0' },
    { id: '', label: '空ID' },
    { id: 'zh_female_vv_uranus_bigtts', label: '默认女声', resourceId: 'seed-tts-2.0' },
  ]);
  assert.equal(list.length, 2);
  assert.equal(list[0].id, 'S_01');
  assert.equal(list[0].label, '旁白');
  assert.equal(list[0].ready, true);
  assert.equal(list[1].id, 'zh_female_vv_uranus_bigtts');
  assert.equal(list[1].resourceId, 'seed-tts-2.0');
});

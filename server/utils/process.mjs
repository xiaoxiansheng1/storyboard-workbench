import { spawn } from 'node:child_process';

/**
 * ffmpeg / ffprobe 子进程的统一封装：永不 reject，由调用方按各自的语义决定成功与失败。
 * 四个原本各写一份的封装（probe、波形、导出、停顿分析）都走这里，
 * 差异只体现在超时、stderr 保留长度和 stdout 的消费方式上。
 *
 * @param {string} bin
 * @param {string[]} args
 * @param {object} [options]
 * @param {number} [options.timeoutMs] 0 表示不设超时
 * @param {number} [options.stderrLimit] 保留 stderr 末尾的字符数，0 表示不收集
 * @param {boolean} [options.collectStdout] 把 stdout 收集成字符串
 * @param {boolean} [options.collectStdoutBuffer] 把 stdout 收集成 Buffer（波形等二进制）
 * @param {(line: string) => void} [options.onStdoutLine] 按行消费 stdout（-progress）
 * @param {(child: import('node:child_process').ChildProcess) => void} [options.onSpawn]
 * @param {(child: import('node:child_process').ChildProcess) => void} [options.onExit]
 * @returns {Promise<{ ok: boolean, code: number | null, stdout: string, stdoutBuffer: Buffer | null, stderr: string, error: Error | null, timedOut: boolean }>}
 */
export function runProcess(bin, args, options = {}) {
  const {
    timeoutMs = 0,
    stderrLimit = 2000,
    collectStdout = false,
    collectStdoutBuffer = false,
    onStdoutLine = null,
    onSpawn = null,
    onExit = null,
  } = options;

  return new Promise((resolve) => {
    const child = spawn(bin, args, { windowsHide: true });
    const chunks = [];
    let stdout = '';
    let pending = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            child.kill('SIGKILL');
          }, timeoutMs)
        : null;

    const done = (code, error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      onExit?.(child);
      resolve({
        ok: !error && !timedOut && code === 0,
        code,
        stdout,
        stdoutBuffer: collectStdoutBuffer ? Buffer.concat(chunks) : null,
        stderr,
        error,
        timedOut,
      });
    };

    if (collectStdout || collectStdoutBuffer || onStdoutLine) {
      child.stdout.on('data', (chunk) => {
        if (collectStdoutBuffer) chunks.push(chunk);
        if (!collectStdout && !onStdoutLine) return;
        const text = chunk.toString();
        if (collectStdout) stdout += text;
        if (!onStdoutLine) return;
        pending += text;
        let index = pending.indexOf('\n');
        while (index >= 0) {
          onStdoutLine(pending.slice(0, index).trim());
          pending = pending.slice(index + 1);
          index = pending.indexOf('\n');
        }
      });
    } else {
      // 没人消费也要排空，否则 ffmpeg 写满管道会卡死
      child.stdout.resume();
    }

    if (stderrLimit > 0) {
      child.stderr.on('data', (chunk) => {
        stderr = `${stderr}${chunk.toString()}`.slice(-stderrLimit);
      });
    } else {
      child.stderr.resume();
    }

    child.on('error', (error) => done(null, error));
    child.on('close', (code) => done(code, null));
    onSpawn?.(child);
  });
}

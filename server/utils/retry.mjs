export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

/** 可取消的延时：signal 已中止或等待期间中止时 reject，供重试间隔使用 */
export function abortableDelay(ms, signal) {
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('已取消'));
      return;
    }
    let timer;
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('已取消'));
    };
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const RETRYABLE =
  /HTTP (5\d\d|429)|fetch failed|network|timeout|超时|aborted|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN/i;

/** 各家供应商共用的限流 / 繁忙文案 */
const TRANSIENT = /限流|rate\s*limit|too\s*many|busy|temporarily/i;

export function isRetryable(error) {
  return RETRYABLE.test(String(error?.message || error));
}

/**
 * 统一的重试判定（jobs 与 audio-jobs 共用）：致命错误优先，其次才看瞬时错误。
 * @param {unknown} error
 * @param {{ fatal?: RegExp, transient?: RegExp }} [patterns] 供应商特有的致命 / 瞬时文案
 */
export function shouldRetry(error, { fatal, transient } = {}) {
  if (!error) return false;
  if (error.name === 'TimeoutError') return true;
  const text = String(error?.message || error);
  if (fatal?.test(text)) return false;
  return isRetryable(error) || TRANSIENT.test(text) || Boolean(transient?.test(text));
}

/** 仅用于幂等的轮询 GET；创建任务的 POST 不重试，避免重复扣积分 */
export async function withRetry(fn, attempts = 2) {
  let last;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await fn();
    } catch (error) {
      last = error;
      if (i === attempts - 1 || !isRetryable(error)) throw error;
      await delay(500 * (i + 1));
    }
  }
  throw last;
}

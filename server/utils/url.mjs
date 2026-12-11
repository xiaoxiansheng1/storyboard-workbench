// 探测类接口（/api/audio/health、/api/audio/test）允许临时换一个 baseUrl 去探活，
// 这里统一收口：只认 http(s)、禁止 URL 内嵌凭据、屏蔽云厂商元数据地址，避免被当成 SSRF 跳板
const BLOCKED_HOSTS = new Set([
  'metadata.google.internal',
  '100.100.100.200', // 阿里云元数据
  'fd00:ec2::254', // AWS IPv6 元数据
]);

function blockedHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (BLOCKED_HOSTS.has(host)) return true;
  // 链路本地地址：AWS/Azure/OpenStack 的元数据服务都落在这个段里
  return /^169\.254\./.test(host) || /^fe80:/.test(host);
}

/**
 * @param {unknown} raw 请求里带的地址，空值表示沿用已配置地址
 * @param {string} fallback 已配置的地址
 * @returns {{ baseUrl: string, error: string | null }}
 */
export function normalizeProbeUrl(raw, fallback) {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  const baseUrl = (trimmed || fallback || '').replace(/\/+$/, '');
  if (!trimmed) return { baseUrl, error: null };

  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return { baseUrl, error: '地址需以 http:// 或 https:// 开头' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { baseUrl, error: '地址需以 http:// 或 https:// 开头' };
  }
  if (url.username || url.password) {
    return { baseUrl, error: '地址里不能带账号密码' };
  }
  if (blockedHost(url.hostname)) {
    return { baseUrl, error: '不允许探测该地址' };
  }
  return { baseUrl, error: null };
}

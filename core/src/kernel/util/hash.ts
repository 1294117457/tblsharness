import crypto from 'node:crypto';

/**
 * 内容哈希 —— 用于增量扫描缓存与派生文件变更检测。
 */

/** 计算字符串的 sha256（截断到 16 位，够用且短）。 */
export function hash(content: string): string {
  return crypto.createHash('sha256').update(content).digest('hex').slice(0, 16);
}

/** 计算 Buffer 的 sha256。 */
export function hashBuffer(content: Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex').slice(0, 16);
}

/** 把对象稳定序列化后哈希（键排序，保证同内容同哈希）。 */
export function hashObject(value: unknown): string {
  return hash(stableStringify(value));
}

/** 稳定序列化（键排序）。 */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    return Object.fromEntries(entries.map(([k, v]) => [k, sortKeys(v)]));
  }
  return value;
}

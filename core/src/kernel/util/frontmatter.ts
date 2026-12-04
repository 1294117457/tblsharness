/**
 * YAML frontmatter 解析/生成。
 *
 * 用于需求层 / 规范层的 MD 文件：
 *   - frontmatter = 结构化状态（status / module / owner …）→ 工具可写；
 *   - 正文 = 叙述内容（背景 / 方案 / 决策 / 分析记录）→ 工具永不覆盖。
 */

/** frontmatter 解析结果。 */
export interface Frontmatter {
  data: Record<string, string>;
  body: string;
  raw: string;
}

const FM = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/** 解析 frontmatter。 */
export function parseFrontmatter(source: string): Frontmatter {
  const match = FM.exec(source);
  if (!match) return { data: {}, body: source, raw: '' };
  const raw = match[1] ?? '';
  const data: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf(':');
    if (idx < 0) continue;
    const key = trimmed.slice(0, idx).trim();
    let value = trimmed.slice(idx + 1).trim();
    if (!value.startsWith('"') && !value.startsWith("'")) {
      const hash = value.indexOf(' #');
      if (hash >= 0) value = value.slice(0, hash).trim();
    }
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    if (key) data[key] = value;
  }
  return { data, body: source.slice(match[0].length), raw };
}

/** 生成 frontmatter 文本。 */
export function buildFrontmatter(
  data: Record<string, string | undefined>,
  raw?: string,
): string {
  const merged: Record<string, string> = {};
  if (raw) {
    for (const [k, v] of Object.entries(parseFrontmatter(`---\n${raw}\n---\n`).data)) {
      merged[k] = v;
    }
  }
  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined) merged[k] = v;
  }
  if (!Object.keys(merged).length) return '';
  return `---\n${Object.entries(merged).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n`;
}

/** 更新 frontmatter 并保留正文。 */
export function updateFrontmatter(
  source: string,
  data: Record<string, string | undefined>,
): string {
  const { raw, body } = parseFrontmatter(source);
  const fm = buildFrontmatter(data, raw);
  return `${fm}${body.startsWith('\n') ? '' : '\n'}${body}`;
}

/** 抽取正文首段（用作摘要）。 */
export function excerpt(body: string, max = 160): string {
  const text = body
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^#{1,6}\s.*$/gm, '')
    .replace(/[*_`>]/g, '')
    .trim();
  if (!text) return '';
  const first = (text.split(/\n\s*\n/)[0] ?? '').replace(/\s+/g, ' ').trim();
  return first.length > max ? `${first.slice(0, max)}…` : first;
}

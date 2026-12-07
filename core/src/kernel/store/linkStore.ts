import fs from 'node:fs/promises';
import path from 'node:path';
import type { Link, LinkIndex } from '../ir/link.js';
import type { WorkspacePaths } from './paths.js';

/**
 * 关系层存储 —— `codial/links.json`。
 *
 * ★ 独立于 facts.json 的理由：
 *   - links 会频繁重算（每次扫描都变），facts.json 是带时间戳的快照；
 *   - 体量大（上千单元 → 上千条边），混在一起会让 facts.json 臃肿；
 *   - 写入频率不同，可以单独缓存。
 */
export class LinkStore {
  constructor(private readonly paths: WorkspacePaths) {}

  private get file(): string {
    return path.join(this.paths.codialDir, 'links.json');
  }

  /** 读全部关系边（不存在返回空）。 */
  async read(): Promise<Link[]> {
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw) as LinkIndex;
      if (parsed.version !== 1 || !Array.isArray(parsed.links)) return [];
      return parsed.links;
    } catch {
      return [];
    }
  }

  /** 全量写入（替换）。 */
  async write(links: Link[]): Promise<void> {
    const index: LinkIndex = {
      version: 1,
      generatedAt: new Date().toISOString(),
      links,
    };
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
    await fs.rename(tmp, this.file);
  }

  /** 查某单元的全部边。 */
  async linksOf(unitId: string): Promise<Link[]> {
    const links = await this.read();
    return links.filter((l) => l.from === unitId || l.to === unitId);
  }

  /** 按 kind 过滤。 */
  async readByKind(kind: Link['kind']): Promise<Link[]> {
    const links = await this.read();
    return links.filter((l) => l.kind === kind);
  }
}

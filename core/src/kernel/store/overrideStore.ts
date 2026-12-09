import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  ClassificationDecision,
  ClassificationTarget,
  OverridesFile,
} from '../../engine/classify/decisions.js';
import type { WorkspacePaths } from './paths.js';

function targetKey(t: ClassificationTarget): string {
  return t.method ? `${t.unitId}#${t.method}` : t.unitId;
}

/**
 * L3 分类裁决持久化存储 —— `codial/overrides.json`。
 *
 * 与 `facts.json` 分离：扫描器只读不覆写，Agent 与人工提交的裁决跨重扫永久保留。
 */
export class OverrideStore {
  constructor(private readonly paths: WorkspacePaths) {}

  private get file(): string {
    return this.paths.overridesFile;
  }

  async readFile(): Promise<OverridesFile> {
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw) as OverridesFile;
      if (parsed.version !== 1 || !Array.isArray(parsed.decisions)) {
        return { version: 1, decisions: [] };
      }
      return parsed;
    } catch {
      return { version: 1, decisions: [] };
    }
  }

  async read(): Promise<ClassificationDecision[]> {
    return (await this.readFile()).decisions;
  }

  async write(decisions: ClassificationDecision[]): Promise<OverridesFile> {
    const payload: OverridesFile = {
      version: 1,
      updatedAt: new Date().toISOString(),
      decisions,
    };
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    await fs.rename(tmp, this.file);
    return payload;
  }

  async upsert(incoming: ClassificationDecision[]): Promise<OverridesFile> {
    const existing = await this.read();
    const map = new Map(existing.map((d) => [targetKey(d.target), d]));
    const now = new Date().toISOString();
    for (const d of incoming) {
      map.set(targetKey(d.target), {
        ...d,
        decidedAt: d.decidedAt ?? now,
      });
    }
    return this.write([...map.values()]);
  }

  async revert(targets: ClassificationTarget[]): Promise<OverridesFile> {
    const removeKeys = new Set(targets.map(targetKey));
    const existing = await this.read();
    const remaining = existing.filter((d) => !removeKeys.has(targetKey(d.target)));
    return this.write(remaining);
  }
}

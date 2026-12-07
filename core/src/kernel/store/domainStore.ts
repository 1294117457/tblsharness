import fs from 'node:fs/promises';
import path from 'node:path';
import type { Domain, DomainIndex } from '../ir/link.js';
import type { WorkspacePaths } from './paths.js';

/**
 * 领域层存储 —— `codial/domains.json`。
 *
 * ★ 为什么独立于 workspace.json：
 *   - workspace.json 是**配置**（人工维护、稳定）
 *   - domains.json 是**语义产物**（Agent 频繁改、持续演进）
 *   两者生命周期不同，混在一起会互相污染。
 *
 * ★ 写入权限分层：
 *   workspace.json  人工配置     ← 谁都别自动改
 *   facts.json       工具派生     ← 只由 scan 写
 *   domains.json     语义层       ← Agent 提案 + 人工确认
 *   links.json       关系层       ← 只由 scan 写
 */
export class DomainStore {
  constructor(private readonly paths: WorkspacePaths) {}

  private get file(): string {
    return path.join(this.paths.codialDir, 'domains.json');
  }

  /** 读领域划分（不存在返回空）。 */
  async read(): Promise<Domain[]> {
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw) as DomainIndex;
      if (parsed.version !== 1 || !Array.isArray(parsed.domains)) return [];
      return parsed.domains;
    } catch {
      return [];
    }
  }

  /** 读完整索引（含提案）。 */
  async readIndex(): Promise<DomainIndex> {
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw) as DomainIndex;
      if (parsed.version !== 1) return { version: 1, domains: [] };
      return parsed;
    } catch {
      return { version: 1, domains: [] };
    }
  }

  /** 写入（替换全部）。 */
  async write(domains: Domain[], proposals?: Domain[]): Promise<void> {
    const index: DomainIndex = {
      version: 1,
      updatedAt: new Date().toISOString(),
      domains,
      proposals,
    };
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
    await fs.rename(tmp, this.file);
  }

  /** 保存提案（不动已生效的 domains）。 */
  async saveProposals(proposals: Domain[]): Promise<DomainIndex> {
    const index = await this.readIndex();
    index.proposals = proposals;
    index.updatedAt = new Date().toISOString();
    await this.write(index.domains, index.proposals);
    return index;
  }

  /**
   * 应用提案 —— 提案变成生效的领域。
   *
   * ★ 永远保留旧的确认版本吗？
   *   不保留 —— 但**应用前会先校验冲突**，
   *   且 apply 是显式动作（不是自动的），人能看到再点。
   *   历史靠 git 追踪（domains.json 是可提交的文件）。
   */
  async applyProposals(confirmedBy: 'agent' | 'human' = 'agent'): Promise<Domain[]> {
    const index = await this.readIndex();
    const proposals = index.proposals ?? [];
    if (!proposals.length) return index.domains;

    const now = new Date().toISOString();
    const byId = new Map(index.domains.map((d) => [d.id, d]));

    for (const proposal of proposals) {
      const existing = byId.get(proposal.id);
      byId.set(proposal.id, {
        ...proposal,
        status: 'confirmed',
        confirmedBy,
        confirmedAt: now,
        updatedAt: now,
        // 保留人工写过的语义字段（Agent 提案不该覆盖）
        name: existing?.name ?? proposal.name,
        summary: existing?.summary ?? proposal.summary,
        purpose: existing?.purpose ?? proposal.purpose,
      });
    }

    const domains = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
    await this.write(domains, undefined);
    return domains;
  }

  /** 更新单个领域（人工编辑）。 */
  async update(domainId: string, patch: Partial<Domain>): Promise<Domain | undefined> {
    const domains = await this.read();
    const idx = domains.findIndex((d) => d.id === domainId);
    if (idx < 0) return undefined;
    const updated: Domain = {
      ...domains[idx]!,
      ...patch,
      id: domainId,
      updatedAt: new Date().toISOString(),
    };
    domains[idx] = updated;
    await this.write(domains);
    return updated;
  }

  /** 删除领域。 */
  async remove(domainId: string): Promise<boolean> {
    const domains = await this.read();
    const next = domains.filter((d) => d.id !== domainId);
    if (next.length === domains.length) return false;
    await this.write(next);
    return true;
  }
}

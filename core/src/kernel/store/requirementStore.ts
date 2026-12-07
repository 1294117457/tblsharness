import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AnalysisEntry,
  Requirement,
  RequirementRef,
  RequirementStatus,
} from '../ir/index.js';
import { excerpt, parseFrontmatter, updateFrontmatter } from '../util/frontmatter.js';
import { resolvePaths, type WorkspacePaths } from './paths.js';

/**
 * 需求层存储 —— `codial/requirements/*.md`。
 *
 * ★ 分层职责：
 *   - frontmatter = 结构化状态（status/module/owner/…）→ 工具可写；
 *   - 正文 = 叙述内容（背景/方案/决策/分析记录）→ **工具永不覆盖**；
 *   - 「分析记录」段由 Agent 追加 —— 这是替代旧文档驱动方式的核心。
 */

export interface RequirementIndex {
  version: 1;
  items: Requirement[];
}

/** 下一个需求 id。 */
export function nextRequirementId(existing: string[]): string {
  const max = existing.reduce((acc, id) => {
    const m = /^REQ-(\d+)$/.exec(id);
    return m ? Math.max(acc, Number(m[1])) : acc;
  }, 0);
  return `REQ-${String(max + 1).padStart(4, '0')}`;
}

/** 需求层读写。 */
export class RequirementStore {
  private readonly paths: WorkspacePaths;

  constructor(root: string) {
    this.paths = resolvePaths(root);
  }

  async readIndex(): Promise<RequirementIndex> {
    try {
      const raw = await fs.readFile(this.paths.requirementsIndex, 'utf8');
      const parsed = JSON.parse(raw) as RequirementIndex;
      return parsed.version === 1 ? parsed : { version: 1, items: [] };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, items: [] };
      throw err;
    }
  }

  async writeIndex(index: RequirementIndex): Promise<void> {
    await fs.mkdir(this.paths.requirementsDir, { recursive: true });
    await fs.writeFile(this.paths.requirementsIndex, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
  }

  async list(filter?: { module?: string; status?: RequirementStatus }): Promise<Requirement[]> {
    const items = (await this.readIndex()).items;
    return items.filter(
      (r) =>
        (!filter?.module || r.module === filter.module) &&
        (!filter?.status || r.status === filter.status),
    );
  }

  async get(id: string): Promise<(Requirement & { body: string }) | undefined> {
    const item = (await this.readIndex()).items.find((r) => r.id === id);
    if (!item) return undefined;
    return { ...item, body: await this.readBody(item.path) };
  }

  async readBody(relPath: string): Promise<string> {
    try {
      return await fs.readFile(path.resolve(this.paths.root, relPath), 'utf8');
    } catch {
      return '';
    }
  }

  async create(input: {
    title: string;
    module?: string;
    owner?: string;
    body?: string;
    status?: RequirementStatus;
  }): Promise<Requirement> {
    const index = await this.readIndex();
    const id = nextRequirementId(index.items.map((r) => r.id));
    const now = new Date().toISOString().slice(0, 10);
    const relPath = `codial/requirements/${id}.md`;
    const body = input.body ?? '## Background\n\n(TBD)\n';
    const source = updateFrontmatter('', {
      codial: 'requirement',
      id,
      title: input.title,
      status: input.status ?? 'draft',
      module: input.module,
      owner: input.owner,
      created: now,
      updated: now,
    });
    await fs.mkdir(this.paths.requirementsDir, { recursive: true });
    await fs.writeFile(path.resolve(this.paths.root, relPath), `${source}\n${body}`, 'utf8');
    const requirement: Requirement = {
      id,
      title: input.title,
      status: input.status ?? 'draft',
      module: input.module,
      owner: input.owner,
      created: now,
      updated: now,
      path: relPath,
      excerpt: excerpt(body),
    };
    index.items.push(requirement);
    await this.writeIndex(index);
    return requirement;
  }

  async update(
    id: string,
    patch: Partial<Pick<Requirement, 'title' | 'status' | 'module' | 'owner'>>,
  ): Promise<Requirement> {
    const index = await this.readIndex();
    const position = index.items.findIndex((r) => r.id === id);
    if (position < 0) throw new Error(`requirement not found: ${id}`);
    const current = index.items[position]!;
    const abs = path.resolve(this.paths.root, current.path);
    const source = await fs.readFile(abs, 'utf8').catch(() => '');
    const updated = patch.status ?? current.status;
    const today = new Date().toISOString().slice(0, 10);
    await fs.writeFile(
      abs,
      updateFrontmatter(source, {
        title: patch.title ?? current.title,
        status: updated,
        module: patch.module ?? current.module,
        owner: patch.owner ?? current.owner,
        updated: today,
      }),
      'utf8',
    );
    const next: Requirement = { ...current, ...patch, status: updated, updated: today };
    index.items[position] = next;
    await this.writeIndex(index);
    return next;
  }

  /** 追加分析记录 —— ★ 需求层的核心动作。 */
  async appendAnalysis(
    id: string,
    content: string,
    author: 'agent' | 'human' = 'agent',
  ): Promise<AnalysisEntry> {
    const index = await this.readIndex();
    const item = index.items.find((r) => r.id === id);
    if (!item) throw new Error(`requirement not found: ${id}`);
    const abs = path.resolve(this.paths.root, item.path);
    const source = await fs.readFile(abs, 'utf8').catch(() => '');
    const { body } = parseFrontmatter(source);
    const entry: AnalysisEntry = { at: new Date().toISOString(), author, content };
    const block = `### ${entry.at.slice(0, 10)} · ${author === 'agent' ? 'Agent' : 'Human'}\n\n${content}\n`;
    const nextBody = appendToSection(body, '分析记录', block);
    await fs.writeFile(
      abs,
      updateFrontmatter(nextBody, { updated: new Date().toISOString().slice(0, 10) }),
      'utf8',
    );
    item.updated = new Date().toISOString().slice(0, 10);
    item.excerpt = excerpt(body);
    await this.writeIndex(index);
    return entry;
  }

  async toRefs(filter?: { module?: string }): Promise<RequirementRef[]> {
    const items = await this.list(filter);
    return items.map((r) => ({
      id: r.id,
      title: r.title,
      status: r.status,
      path: r.path,
      excerpt: r.excerpt,
      updated: r.updated,
    }));
  }
}

/** 追加到 Markdown 的 `## section` 末尾。 */
export function appendToSection(body: string, section: string, block: string): string {
  const heading = `## ${section}`;
  const lines = body.split('\n');
  const index = lines.findIndex((l) => l.trim() === heading);
  if (index < 0) {
    return `${body.replace(/\s+$/, '')}\n\n${heading}\n\n${block}`;
  }
  let end = lines.length;
  for (let i = index + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i]!)) { end = i; break; }
  }
  const before = lines.slice(0, end).join('\n').replace(/\s+$/, '');
  const after = lines.slice(end).join('\n');
  return `${before}\n\n${block.replace(/\n+$/, '')}\n${after ? `\n${after}` : ''}`;
}

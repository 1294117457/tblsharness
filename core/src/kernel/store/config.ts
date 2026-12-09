import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { WorkspaceConfig, WorkspaceProject } from '../ir/index.js';
import { projectAbsPath, toRelative } from './paths.js';
import { listFiles } from '../util/glob.js';

/**
 * 工作区配置 —— `codial/workspace.json`（人写）。
 *
 * 工作区 = 一组工程链接。工程路径存相对工作区的路径，
 * 这样工作区可以 git 管理、拷走还能用。
 */

/** 默认工作区配置。 */
export function defaultWorkspace(name = 'workspace'): WorkspaceConfig {
  return {
    version: 1,
    name,
    projects: [],
    databases: [],
    modules: [],
    standards: [],
    staleDays: 14,
  };
}

/** 校验工作区配置，返回问题列表（空 = 合法）。 */
export function validateWorkspace(input: unknown): string[] {
  const problems: string[] = [];
  if (!input || typeof input !== 'object') return ['配置必须是对象'];
  const cfg = input as Partial<WorkspaceConfig>;
  if (cfg.version !== 1) problems.push(`version 必须是 1（当前：${String(cfg.version)}）`);
  if (typeof cfg.name !== 'string' || !cfg.name) problems.push('name 必须是非空字符串');
  if (!Array.isArray(cfg.projects)) problems.push('projects 必须是数组');
  else {
    const ids = new Set<string>();
    for (const [i, p] of cfg.projects.entries()) {
      if (!p.id) problems.push(`projects[${i}].id 必填`);
      else if (ids.has(p.id)) problems.push(`工程 id 重复：${p.id}`);
      else ids.add(p.id);
      if (!p.path) problems.push(`projects[${i}].path 必填`);
      for (const root of p.scan?.roots ?? []) {
        if (!root.stack) problems.push(`projects[${i}].scan.roots[].stack 必填`);
        if (!root.path) problems.push(`projects[${i}].scan.roots[].path 必填`);
      }
    }
  }
  return problems;
}

/** 读工作区配置。 */
export async function readWorkspace(file: string): Promise<WorkspaceConfig> {
  try {
    const raw = await fs.readFile(file, 'utf8');
    const parsed = JSON.parse(raw) as WorkspaceConfig;
    const problems = validateWorkspace(parsed);
    if (problems.length) throw new Error(`workspace.json 不合法：\n  - ${problems.join('\n  - ')}`);
    return parsed;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return defaultWorkspace();
    throw err;
  }
}

/** 写工作区配置。 */
export async function writeWorkspace(file: string, config: WorkspaceConfig): Promise<void> {
  const problems = validateWorkspace(config);
  if (problems.length) throw new Error(`workspace.json 不合法：\n  - ${problems.join('\n  - ')}`);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
}

/**
 * 添加一个工程到工作区。
 * @param workspaceRoot 工作区根目录
 * @param file workspace.json 路径
 * @param input 工程信息（id 可省略 —— 从目录名自动推导）
 */
export async function addProject(
  workspaceRoot: string,
  file: string,
  input: { id?: string; name?: string; path: string; stacks?: string[] },
): Promise<WorkspaceConfig> {
  const config = await readWorkspace(file);
  const rawPath = input.path.trim();
  if (!rawPath) throw new Error('工程目录路径不能为空');
  const expanded =
    rawPath === '~'
      ? os.homedir()
      : rawPath.startsWith('~/') || rawPath.startsWith('~\\')
        ? path.join(os.homedir(), rawPath.slice(2))
        : rawPath;
  const abs = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(process.cwd(), expanded);
  const stat = await fs.stat(abs).catch(() => null);
  if (!stat?.isDirectory()) throw new Error(`目录不存在：${abs}`);

  // ★ id 可以不给 —— 从目录名推导，同名时加序号。
  //   以前 id 是必填的，Web 端「选个目录加进来」只传 path，
  //   于是 id 成了空串，写 workspace.json 时校验失败：
  //   「projects[0].id 必填」。id 本来就不该让调用方操心。
  const id = input.id?.trim() || deriveProjectId(path.basename(abs), config.projects);
  if (config.projects.some((p) => p.id === id)) {
    throw new Error(`工程 id 已存在：${id}`);
  }

  const relativePath = toRelative(workspaceRoot, abs) || '.';
  const stacks = input.stacks ?? (await detectStacks(abs));
  config.projects.push({
    id,
    name: input.name?.trim() || path.basename(abs) || abs,
    path: relativePath,
    scan: {
      stacks,
      // 不写空 roots：扫描时按 stacks 推导默认根。
      // 写 `roots: []` 会被当成「显式配置了零个根」，导致工程扫不出任何东西。
    },
  });
  await writeWorkspace(file, config);
  return config;
}

/**
 * 从目录名推导工程 id —— 同名加序号。
 *
 *   保留中英文与数字，其余字符换成 `-`；空结果兜底成 `project`。
 */
function deriveProjectId(base: string, existing: WorkspaceProject[]): string {
  const taken = new Set(existing.map((p) => p.id));
  const slug =
    base
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'project';
  if (!taken.has(slug)) return slug;
  let n = 2;
  while (taken.has(`${slug}-${n}`)) n++;
  return `${slug}-${n}`;
}

/**
 * 探测目录里实际存在的技术栈。
 *
 * 没有这一步的话，一个混合仓（前端 + 后端 + 采集器）会被按全部技术栈全量扫一遍，
 * 而 .java 文件只会在 java 适配器里被命中，所以最终结果其实一样 ——
 * 但 stacks 全开会让每个适配器都白跑一次 glob。
 */
async function detectStacks(root: string): Promise<string[]> {
  const stacks: string[] = [];
  const probes: { stack: string; pattern: string }[] = [
    { stack: 'java', pattern: '**/*.java' },
    { stack: 'python', pattern: '**/*.py' },
    { stack: 'vue', pattern: '**/*.vue' },
    { stack: 'react', pattern: '**/*.tsx' },
  ];
  for (const probe of probes) {
    const files = await listFiles({
      cwd: root,
      include: [probe.pattern],
      exclude: ['**/node_modules/**', '**/target/**', '**/dist/**', '**/.git/**'],
    }).catch(() => [] as string[]);
    if (files.length) stacks.push(probe.stack);
  }
  // 没有 .vue 但有 .ts —— 可能是 Vue（纯 TS 的 Vue 项目）
  if (!stacks.includes('vue') && !stacks.includes('react')) {
    const ts = await listFiles({
      cwd: root,
      include: ['**/*.ts'],
      exclude: ['**/node_modules/**', '**/dist/**', '**/.git/**'],
    }).catch(() => [] as string[]);
    if (ts.length) stacks.push('vue');
  }
  return stacks.length ? stacks : ['java', 'python', 'vue', 'react'];
}

/** 从工作区移除工程。 */
export async function removeProject(file: string, id: string): Promise<WorkspaceConfig> {
  const config = await readWorkspace(file);
  const before = config.projects.length;
  config.projects = config.projects.filter((p) => p.id !== id);
  if (config.projects.length === before) throw new Error(`工程不存在：${id}`);
  await writeWorkspace(file, config);
  return config;
}

/** 列出工程（含绝对路径与存在性）。 */
export async function listProjects(
  workspaceRoot: string,
  file: string,
): Promise<{
  id: string;
  name?: string;
  path: string;
  absolutePath: string;
  exists: boolean;
  stacks?: string[];
}[]> {
  const config = await readWorkspace(file);
  return Promise.all(
    config.projects.map(async (p) => {
      const absolutePath = projectAbsPath(workspaceRoot, p.path);
      const exists = await fs.stat(absolutePath).then((s) => s.isDirectory()).catch(() => false);
      return {
        id: p.id,
        name: p.name,
        path: p.path,
        absolutePath,
        exists,
        stacks: p.scan?.stacks,
      };
    }),
  );
}

/** 合并配置（默认 ← 用户）。 */
export function mergeWorkspace(base: WorkspaceConfig, override: Partial<WorkspaceConfig>): WorkspaceConfig {
  return {
    ...base,
    ...override,
    projects: override.projects ?? base.projects,
    databases: override.databases ?? base.databases,
    modules: override.modules ?? base.modules,
    standards: override.standards ?? base.standards,
  };
}

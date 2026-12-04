import path from 'node:path';
import os from 'node:os';

/**
 * 全局工作区注册表路径 —— 与具体工作区无关。
 * 可用 ECP_HOME 覆盖，默认 ~/.ecp/workspaces.json。
 */
export function globalWorkspaceIndexFile(): string {
  const home = process.env.ECP_HOME ? path.resolve(process.env.ECP_HOME) : path.join(os.homedir(), '.ecp');
  return path.join(home, 'workspaces.json');
}
/**
 * 全部路径解析 —— 内核里唯一的路径知识来源。
 *
 * ★ 工作区是一等抽象：
 *   - root = 独立工作区目录（只存 ecp/，不存代码）；
 *   - 代码工程通过 workspace.json 的 projects[].path 链接（相对工作区）。
 */

/** ECP 数据目录名。 */
export const ECP_DIR = 'ecp';

/** 派生视图目录（相对工作区根）。 */
export const VIEWS_DIR = path.join('docs', 'ECP');

/** 工作区布局。 */
export interface WorkspacePaths {
  /** 工作区根目录（绝对路径） */
  root: string;
  /** ecp/ 目录 */
  ecpDir: string;
  /** workspace.json */
  workspaceFile: string;
  /** 旧格式 .ecp.json（兼容） */
  configFile: string;
  /** facts.json */
  factsFile: string;
  /** edges.json */
  edgesFile: string;
  /** bindings.json（Agent 裁决） */
  bindingsFile: string;
  /** 需求目录 */
  requirementsDir: string;
  /** 需求索引 */
  requirementsIndex: string;
  /** 规范目录 */
  standardsDir: string;
  /** ADR 目录 */
  adrsDir: string;
  /** 派生上下文包目录 */
  contextDir: string;
  /** 活跃切片目录（临时，不入 git） */
  activeDir: string;
  /** 派生视图目录 */
  viewsDir: string;
  /** 数据库快照目录 */
  dbDir: string;
  /** 工作区注册表文件（全局，记录多个工作区） */
  workspaceIndexFile: string;
}

/** 从工作区根推出全部路径。 */
export function resolvePaths(root: string): WorkspacePaths {
  const abs = path.resolve(root);
  const ecpDir = path.join(abs, ECP_DIR);
  return {
    root: abs,
    ecpDir,
    workspaceFile: path.join(ecpDir, 'workspace.json'),
    configFile: path.join(ecpDir, '.ecp.json'),
    factsFile: path.join(ecpDir, 'facts.json'),
    edgesFile: path.join(ecpDir, 'edges.json'),
    bindingsFile: path.join(ecpDir, 'bindings.json'),
    requirementsDir: path.join(ecpDir, 'requirements'),
    requirementsIndex: path.join(ecpDir, 'requirements', 'index.json'),
    standardsDir: path.join(ecpDir, 'standards'),
    adrsDir: path.join(ecpDir, 'adrs'),
    contextDir: path.join(ecpDir, 'context'),
    activeDir: path.join(ecpDir, 'context', 'active'),
    viewsDir: path.join(abs, VIEWS_DIR),
    dbDir: path.join(ecpDir, 'db'),
    workspaceIndexFile: globalWorkspaceIndexFile(),
  };
}

/** 相对工作区根的路径（统一正斜杠）。 */
export function toRelative(root: string, target: string): string {
  return path.relative(path.resolve(root), path.resolve(target)).split(path.sep).join('/');
}

/** 相对路径 → 绝对路径。 */
export function toAbsolute(root: string, target: string): string {
  return path.resolve(path.resolve(root), target);
}

/** 解析工程的绝对路径（相对于工作区）。 */
export function projectAbsPath(workspaceRoot: string, projectPath: string): string {
  return path.resolve(workspaceRoot, projectPath);
}

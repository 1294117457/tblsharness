import { FRONTEND_STACKS, type CodeUnit } from '../ir/index.js';
import type { Link as LinkType } from '../ir/link.js';
import { routePathsMatch } from './frontend.js';

/**
 * 关系层 —— 把「代码单元」连成网。
 *
 * ★ 为什么要单独一层：
 *   `CodeUnit` 是**点**（一个类、一个文件），但工程的价值在**线**：
 *     前端 api.ts --HTTP--> 后端 Controller --SQL--> 数据库表
 *
 *   没有这层，领域划分就只能靠路径猜；有了这层，
 *   「auth 领域」= 沿边扩展出来的连通子图。
 *
 * ★ 存独立文件 `codial/links.json`（不塞 facts.json）：
 *   - 关系会频繁重算（每次扫描都变），facts.json 是快照；
 *   - 体量大（上千单元 → 上千条边），混在一起会让 facts.json 臃肿。
 */

/**
 * 边的类型。
 */
export type LinkKind =
  /** 前端调用后端（HTTP 路径匹配） */
  | 'http'
  /** 代码访问数据库表 */
  | 'table'
  /** 代码引用代码（import / 调用） */
  | 'code'
  /** 跨工程引用 */
  | 'project';

/**
 * 一条关系边。
 */
export interface Link extends LinkType {}

/**
 * 关系层文件 —— `codial/links.json`。
 */
export interface LinkIndex {
  version: 1;
  generatedAt?: string;
  links: Link[];
}

/**
 * 构建链接参数。
 */
export interface BuildLinksOptions {
  /** 数据库 id → 默认 schema（用于补全表的 schema） */
  dbSchemas?: Record<string, string>;
  /** 数据库 id 列表（表名前缀可能是 dbId） */
  dbIds?: string[];
}

/**
 * 构建全部关系边。
 *
 * ★ 三条边，对应「贯穿前后端数据库」的三个环节：
 *
 *   1. http   前端 api.ts ──路径匹配──→ 后端 Controller
 *            依据：归一化后的路由路径相同（`/api/users/{id}`）
 *
 *   2. table  后端代码单元 ──ORM/SQL──→ 数据库表
 *            依据：@Table(name) / __tablename__ / MyBatis resultType
 *
 *   3. code   代码 ──import/引用──→ 代码
 *            依据：Java import、TS import、Python import
 *
 * ★ 为什么 table 边要单独存在（而不是塞进 CodeUnit.tables）：
 *   `CodeUnit.tables` 是「这个类声明了哪张表」（单向、局部）；
 *   `Link` 是「谁用了哪张表」（关系、可扩展到跨单元）。
 *   领域视图需要后者：一张表被多个单元用，就能看出「共享表」。
 */
export function buildLinks(units: CodeUnit[], options: BuildLinksOptions = {}): Link[] {
  const links: Link[] = [];
  const push = (link: Link) => links.push(link);
  const unitById = new Map(units.map((u) => [u.id, u]));

  // ── 1. http 边：前端 → 后端 ──
  for (const link of buildHttpLinks(units)) push(link);

  // ── 2. table 边：代码 → 表 ──
  for (const link of buildTableLinks(units, options)) push(link);

  // ── 3. code 边：代码 → 代码 ──
  for (const link of buildCodeLinks(units, unitById)) push(link);

  return links;
}

/**
 * 前端 ↔ 后端 HTTP 匹配。
 *
 * ★ v2 改动：**双向宽松匹配**。
 *   前端路由/调用路径通常没有 `/api` 前缀（那是 axios baseURL 加的），
 *   后端接口有 `/api`。所以用 `routePathsMatch` 忽略首段 `api`。
 *
 * ★ 前端判定用 **stack**（技术栈）而不是 role ——
 *   因为后端 Controller 的 role 也是 'entry'，用 role 会把后端误判成前端。
 *   前端 stack 清单见 FRONTEND_STACKS。
 */
export function buildHttpLinks(units: CodeUnit[]): Link[] {
  const links: Link[] = [];
  const isFrontend = (u: CodeUnit): boolean => FRONTEND_STACKS.has(u.stack);
  const backend = units.filter((u) => !isFrontend(u) && u.routes?.length);
  const frontend = units.filter((u) => isFrontend(u) && u.routes?.length);

  for (const fe of frontend) {
    for (const feRoute of fe.routes ?? []) {
      for (const be of backend) {
        for (const beRoute of be.routes ?? []) {
          if (feRoute.method !== beRoute.method) continue;
          if (!routePathsMatch(feRoute.path, beRoute.path)) continue;
          links.push({
            from: fe.id,
            to: be.id,
            kind: 'http',
            via: `${feRoute.method} ${beRoute.path}`,
            confidence: 0.95,
            fromStack: fe.stack,
            toStack: be.stack,
            fromFile: fe.file,
            toFile: be.file,
            note: '路由路径一致',
          });
        }
      }
    }
  }
  return links;
}

/**
 * 代码 → 数据库表。
 */
export function buildTableLinks(units: CodeUnit[], options: BuildLinksOptions = {}): Link[] {
  const links: Link[] = [];
  for (const unit of units) {
    for (const table of unit.tables ?? []) {
      // 表 id 可能是 `dbId:tableKey` 形式
      const rawKey = table.key;
      const dbId = options.dbIds?.find((d) => rawKey.startsWith(`${d}:`));
      const tableKey = dbId ? rawKey.slice(dbId.length + 1) : rawKey;
      links.push({
        from: unit.id,
        to: `db:${dbId ?? ''}${tableKey}`,
        kind: 'table',
        via: table.via ?? 'orm',
        confidence: table.via === 'mybatis' ? 0.9 : 0.95,
        fromStack: unit.stack,
        toFile: unit.file,
        tableKey,
        note: table.schema ? `schema=${table.schema}` : undefined,
      });
    }
  }
  return links;
}

/**
 * 代码 → 代码（import / 引用）。
 *
 * ★ v2 改动：前端组件引用（`@/features/...`）需要解析成工程内路径才能匹配上。
 */
export function buildCodeLinks(units: CodeUnit[], unitById: Map<string, CodeUnit>): Link[] {
  const links: Link[] = [];

  // ★ 完整 FQN 索引（优先精确匹配，避免 Python 多模块同名文件如 service.py 冲突）
  const byProjectFqn = new Map<string, CodeUnit>();
  const byFqn = new Map<string, CodeUnit>();
  const byProjectSymbol = new Map<string, CodeUnit>();
  const unitsByProject = new Map<string, CodeUnit[]>();
  for (const unit of units) {
    const pFqnKey = `${unit.projectId}:${unit.fqn}`;
    if (!byProjectFqn.has(pFqnKey)) byProjectFqn.set(pFqnKey, unit);
    if (!byFqn.has(unit.fqn)) byFqn.set(unit.fqn, unit);
    if (unit.symbol) {
      const symKey = `${unit.projectId}:${unit.symbol}`;
      if (!byProjectSymbol.has(symKey)) byProjectSymbol.set(symKey, unit);
    }
    const list = unitsByProject.get(unit.projectId) ?? [];
    list.push(unit);
    unitsByProject.set(unit.projectId, list);
  }

  // 先建立简单类名 → unit 的索引（跨工程可能重名，取第一个）
  const bySimpleName = new Map<string, CodeUnit>();
  for (const unit of units) {
    const simple = unit.fqn.split('.').pop() ?? unit.fqn;
    if (!bySimpleName.has(simple)) bySimpleName.set(simple, unit);
  }

  // ★ 同工程内的简单类名索引 —— 优先用它，避免跨工程同名误连
  const byProjectSimpleName = new Map<string, CodeUnit>();
  for (const unit of units) {
    const simple = unit.fqn.split('.').pop() ?? unit.fqn;
    const key = `${unit.projectId}:${simple}`;
    if (!byProjectSimpleName.has(key)) byProjectSimpleName.set(key, unit);
  }

  // ★ 接口 → 实现 —— Spring 常见的「注入接口、实现在 Impl 里」
  //   Controller import 的是 AgentConversationService，
  //   但代码里只有 AgentConversationServiceImpl。
  //   不做这层映射，后端链路就停在 Controller 一层。
  const implByInterface = new Map<string, CodeUnit>();
  for (const unit of units) {
    const simple = unit.fqn.split('.').pop() ?? unit.fqn;
    if (!simple.endsWith('Impl')) continue;
    const iface = simple.slice(0, -4);
    const key = `${unit.projectId}:${iface}`;
    if (!implByInterface.has(key)) implByInterface.set(key, unit);
  }

  // 文件路径索引（前端组件引用用）—— 同工程内按相对路径匹配
  const byFile = new Map<string, CodeUnit>();
  for (const unit of units) {
    if (!byFile.has(unit.file)) byFile.set(unit.file, unit);
  }

  for (const unit of units) {
    for (const ref of unit.refs ?? []) {
      if (ref.kind !== 'code') continue;

      // 1) 直接 id 命中
      let target = unitById.get(ref.target);

      // 1.2) Python 相对导入解析（`.service` / `..repo.task_repo`）
      const resolvedFqn =
        unit.stack === 'python' && ref.target.startsWith('.')
          ? resolvePythonRelativeFqn(unit.fqn, ref.target)
          : ref.target;

      // 1.5) 完整 FQN 精确命中（先同工程，再跨工程；含 Python 包 __init__）
      if (!target && resolvedFqn) {
        target =
          byProjectFqn.get(`${unit.projectId}:${resolvedFqn}`) ??
          byProjectFqn.get(`${unit.projectId}:${resolvedFqn}.__init__`) ??
          byFqn.get(resolvedFqn) ??
          byFqn.get(`${resolvedFqn}.__init__`);
      }

      // 1.8) Python 根前缀偏移后缀命中（如文件在 src/app/order/service.py，import 为 app.order.service）
      if (!target && resolvedFqn && resolvedFqn.includes('.')) {
        const suffix = `.${resolvedFqn}`;
        const initSuffix = `.${resolvedFqn}.__init__`;
        const candidates = unitsByProject.get(unit.projectId) ?? [];
        target = candidates.find((u) => u.fqn.endsWith(suffix) || u.fqn.endsWith(initSuffix));
      }

      // 1.9) 同工程符号名命中（如 Python 类名 TaskService 对应 symbol）
      if (!target) {
        const targetSimple = (resolvedFqn ?? ref.target).split('.').pop() ?? ref.target;
        target = byProjectSymbol.get(`${unit.projectId}:${targetSimple}`);
      }

      // 2) 简单类名命中 —— ★ 先在同工程内找（避免跨工程同名误连）
      if (!target) {
        const targetSimple = (resolvedFqn ?? ref.target).split('.').pop() ?? ref.target;
        target =
          byProjectSimpleName.get(`${unit.projectId}:${targetSimple}`) ??
          bySimpleName.get(targetSimple);
      }

      // 2.5) ★ 接口 → 实现 —— 注入的是接口，代码在 Impl 里
      if (!target) {
        const targetSimple = ref.target.split('.').pop() ?? ref.target;
        target = implByInterface.get(`${unit.projectId}:${targetSimple}`);
      }

      // 3) ★ 前端路径命中 —— 把 `@/features/x.vue` 之类的 spec
      //    映射到同工程内的相对路径
      if (!target) {
        const resolved = resolveFrontendRef(ref.target, unit.file);
        if (resolved) {
          target = byFile.get(resolved);
          // 再试一次：去掉 src/ 前缀
          if (!target && resolved.startsWith('src/')) {
            target = byFile.get(resolved.slice(4));
          }
        }
      }

      if (!target || target.id === unit.id) continue;
      links.push({
        from: unit.id,
        to: target.id,
        kind: 'code',
        via: ref.target,
        confidence: ref.confidence ?? 0.8,
        fromStack: unit.stack,
        toStack: target.stack,
        fromFile: unit.file,
        toFile: target.file,
        note: ref.note ?? '代码引用',
      });
    }
  }

  // ── ★ 接口 → 实现 的反向边 ──
  //   Controller 注入接口（AgentConversationService），
  //   但业务代码在 Impl（AgentConversationServiceImpl）里。
  //   没有这条边，链路就停在「接口」这一层，看不到真实实现。
  for (const [key, impl] of implByInterface) {
    const ifaceName = key.slice(key.indexOf(':') + 1);
    const iface = byProjectSimpleName.get(key);
    if (!iface) continue;
    links.push({
      from: iface.id,
      to: impl.id,
      kind: 'code',
      via: `实现 ${ifaceName}`,
      confidence: 0.85,
      fromStack: iface.stack,
      toStack: impl.stack,
      fromFile: iface.file,
      toFile: impl.file,
      note: '接口实现',
    });
  }
  return links;
}

/** 将 Python 相对导入（`.service` / `..repo.task`）基于当前模块 FQN 还原为完整模块路径。 */
function resolvePythonRelativeFqn(fromFqn: string, relTarget: string): string | undefined {
  const m = /^(\.+)(.*)$/.exec(relTarget);
  if (!m) return undefined;
  const dots = m[1]!.length;
  const rest = m[2] ?? '';
  const parts = fromFqn.split('.');
  // 去掉自身模块名（`.` 表示同包，`..` 表示上一级包）
  const dropCount = Math.min(dots, parts.length);
  const base = parts.slice(0, parts.length - dropCount);
  if (!rest) return base.join('.');
  return [...base, ...rest.split('.').filter(Boolean)].join('.');
}

/**
 * ★ 解析前端引用路径 → 工程内相对路径。
 *
 *   `@/features/agent/views/List.vue` → `src/features/agent/views/List.vue`
 *   `./List.vue` → `features/agent/views/List.vue`（相对调用方所在目录）
 */
export function resolveFrontendRef(target: string, fromFile: string): string | undefined {
  if (target.startsWith('@/')) return `src/${target.slice(2)}`;
  if (target.startsWith('~/')) return `src/${target.slice(2)}`;
  if (target.startsWith('./') || target.startsWith('../')) {
    const base = fromFile.split('/').slice(0, -1);
    const parts = target.split('/');
    const stack: string[] = [...base];
    for (const part of parts) {
      if (part === '.') continue;
      if (part === '..') {
        stack.pop();
        continue;
      }
      stack.push(part);
    }
    return stack.join('/');
  }
  return undefined;
}

/**
 * 沿边扩展一跳 —— 领域视图的核心算法。
 *
 * 给定一批种子单元，返回它们直接关联到的其它单元。
 */
export function expandOneHop(seeds: string[], links: Link[]): Map<string, Link[]> {
  const result = new Map<string, Link[]>();
  const seedSet = new Set(seeds);
  for (const link of links) {
    if (seedSet.has(link.from) && !seedSet.has(link.to)) {
      const arr = result.get(link.to) ?? [];
      arr.push(link);
      result.set(link.to, arr);
    } else if (seedSet.has(link.to) && !seedSet.has(link.from)) {
      const arr = result.get(link.from) ?? [];
      arr.push(link);
      result.set(link.from, arr);
    }
  }
  return result;
}

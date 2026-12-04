import { FRONTEND_STACKS, type CodeUnit, type Facts, type Stack } from '../ir/index.js';
import type { Domain, DomainChain, DomainView, Link } from '../ir/link.js';

/**
 * 领域视图 —— 前端 / 后端 / 数据库三合一。
 *
 * ★ 这是「贯穿」真正落地的地方：
 *   一个领域（domain）不是代码单元的集合，而是**连通子图**。
 *   成员 + 边 → 前端哪些文件、后端哪些文件、哪些表、怎么串起来的。
 *
 * ★ 视图对人和 Agent 都友好：
 *   - 人：一眼看到「这个业务横跨哪几层」
 *   - Agent：拿到的是结构化数据，可直接推理
 *
 * ★ v2：技术栈无关 —— 用 `role` 判断前后端，不用 `side`。
 *   前端 = role 是 entry(前端栈) / ui / client
 *   后端 = role 是 entry(后端栈) / business / persistence / entity
 */

/** 构建领域视图。 */
export function buildDomainView(
  domain: Domain,
  facts: Facts,
  links: Link[],
  _options: { includeNeighbors?: boolean } = {},
): DomainView {
  const units = facts.units ?? [];
  const unitById = new Map(units.map((u) => [u.id, u]));

  // ── 成员单元 ──
  const memberUnits: CodeUnit[] = [];
  for (const member of domain.members) {
    const unit = unitById.get(member.unitId);
    if (unit) memberUnits.push(unit);
  }

  // ── 侧向切分（技术栈无关）──
  const frontendUnits = memberUnits.filter((u) => isFrontend(u));
  const backendUnits = memberUnits.filter((u) => !isFrontend(u));
  const otherUnits: CodeUnit[] = [];

  // ── 路由 ──
  const frontendRoutes = collectRoutes(frontendUnits);
  const backendRoutes = collectRoutes(backendUnits);

  // ── 表（从成员单元的 tables + table 边）──
  const tableKeys = new Set<string>(domain.tables ?? []);
  for (const unit of memberUnits) {
    for (const t of unit.tables ?? []) tableKeys.add(t.key);
  }
  // table 边（谁用了表）
  const tableUsage = new Map<string, string[]>();
  for (const link of links) {
    if (link.kind !== 'table' || !link.tableKey) continue;
    const arr = tableUsage.get(link.tableKey) ?? [];
    if (!arr.includes(link.from)) arr.push(link.from);
    tableUsage.set(link.tableKey, arr);
  }

  const snapshotByKey = new Map((facts.tables ?? []).map((t) => [t.key, t]));
  const tables = [...tableKeys].map((key) => {
    const snap = snapshotByKey.get(key);
    const [schema, shortKey] = key.includes('.') ? key.split('.', 2) : [snap?.schema, key];
    return {
      key: shortKey ?? key,
      schema,
      columns: snap?.columns?.map((c) => ({
        name: c.name,
        type: c.type,
        primaryKey: c.primaryKey,
      })),
      usedBy: tableUsage.get(key),
    };
  });

  // ── 跨链证据 ──
  const chains = buildChains(links, unitById, memberUnits);

  return {
    domain: domain.id,
    name: domain.name,
    summary: domain.summary,
    status: domain.status,
    rationale: domain.rationale,
    frontend: {
      files: unique(frontendUnits.map((u) => u.file)),
      units: domain.members.filter((m) => {
        const u = unitById.get(m.unitId);
        return u ? isFrontend(u) : false;
      }),
      routes: frontendRoutes,
    },
    backend: {
      files: unique(backendUnits.map((u) => u.file)),
      units: domain.members.filter((m) => {
        const u = unitById.get(m.unitId);
        return u ? !isFrontend(u) : false;
      }),
      routes: backendRoutes,
    },
    database: { tables },
    others: otherUnits.length
      ? [...groupByStack(otherUnits).entries()].map(([stack, list]) => ({
          stack,
          files: unique(list.map((u) => u.file)),
          units: domain.members.filter((m) => {
            const u = unitById.get(m.unitId);
            return u?.stack === stack;
          }),
        }))
      : undefined,
    chains,
    stats: {
      units: memberUnits.length,
      frontendFiles: unique(frontendUnits.map((u) => u.file)).length,
      backendFiles: unique(backendUnits.map((u) => u.file)).length,
      tables: tables.length,
      routes: frontendRoutes.length + backendRoutes.length,
      chains: chains.length,
    },
  };
}

/** ★ 是否是前端单元。 */
function isFrontend(unit: CodeUnit): boolean {
  if (FRONTEND_STACKS.has(unit.stack)) return true;
  // ★ v4：'ui' / 'request' 层已取消 —— 前端靠 stack 判定
  return false;
}

/**
 * 构建跨链证据 —— 前端 → 后端 → 表。
 *
 * ★ 这是「三合一」的证明：
 *   一个业务流在三层都有落点，且能串成一条链。
 */
export function buildChains(
  links: Link[],
  unitById: Map<string, CodeUnit>,
  memberUnits: CodeUnit[],
): DomainChain[] {
  const memberIds = new Set(memberUnits.map((u) => u.id));
  const chains: DomainChain[] = [];

  // http 边：前端 → 后端
  for (const link of links) {
    if (link.kind !== 'http') continue;
    if (!memberIds.has(link.from) && !memberIds.has(link.to)) continue;

    const fromUnit = unitById.get(link.from);
    const toUnit = unitById.get(link.to);
    const frontend = fromUnit && isFrontend(fromUnit) ? fromUnit : toUnit && isFrontend(toUnit) ? toUnit : undefined;
    const backend = fromUnit && !isFrontend(fromUnit) ? fromUnit : toUnit && !isFrontend(toUnit) ? toUnit : undefined;
    if (!frontend || !backend) continue;

    // 往后端再走一跳，找表
    const tables = tablesReachable(links, backend.id);
    const [method, path] = (link.via ?? '').split(' ');

    chains.push({
      method,
      path,
      frontend: frontend.id,
      backend: backend.id,
      tables: tables.length ? tables : undefined,
      confidence: link.confidence,
    });
  }

  return chains;
}

/** 从某单元出发，沿 table 边找到表。 */
function tablesReachable(links: Link[], unitId: string): string[] {
  const tables: string[] = [];
  for (const link of links) {
    if (link.kind !== 'table') continue;
    if (link.from !== unitId) continue;
    if (link.tableKey && !tables.includes(link.tableKey)) tables.push(link.tableKey);
  }
  return tables;
}

/** 收集路由。 */
function collectRoutes(units: CodeUnit[]): { method: string; path: string; file?: string }[] {
  const routes: { method: string; path: string; file?: string }[] = [];
  const seen = new Set<string>();
  for (const unit of units) {
    for (const route of unit.routes ?? []) {
      const key = `${route.method} ${route.path}`;
      if (seen.has(key)) continue;
      seen.add(key);
      routes.push({ method: route.method, path: route.path, file: unit.file });
    }
  }
  return routes;
}

/** 按技术栈分组。 */
function groupByStack(units: CodeUnit[]): Map<Stack, CodeUnit[]> {
  const map = new Map<Stack, CodeUnit[]>();
  for (const unit of units) {
    const arr = map.get(unit.stack) ?? [];
    arr.push(unit);
    map.set(unit.stack, arr);
  }
  return map;
}

function unique(items: string[]): string[] {
  return [...new Set(items)];
}

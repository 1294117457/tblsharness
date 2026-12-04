import type { Edge, Facts, Graph, ModuleMatrix } from '../ir/index.js';

/** ????????? */
export function buildGraph(facts: Facts): Graph {
  const edges: Edge[] = [];
  const modules = facts.modules.map((m) => m.id);

  for (const module of facts.modules) {
    // ???? ? ?
    for (const unit of module.codeUnits ?? []) {
      for (const table of unit.tables ?? []) {
        const tableOwner = findTableOwner(facts, table.key) ?? 'unassigned';
        if (tableOwner !== module.id || unit.belong === 'secondary') {
          edges.push({
            from: `module:${module.id}`,
            to: `module:${tableOwner}`,
            kind: 'table',
            via: `${unit.fqn} ? ${table.key}`,
            confidence: 0.8,
          });
        }
      }
      // ???? ? ?????????????
      for (const ref of unit.refs ?? []) {
        if (ref.kind !== 'code') continue;
        const targetModule = findUnitOwner(facts, ref.target);
        if (targetModule && targetModule !== module.id) {
          edges.push({
            from: `module:${module.id}`,
            to: `module:${targetModule}`,
            kind: 'code',
            via: `${unit.fqn} ? ${ref.target}`,
            confidence: 0.9,
          });
        }
      }
    }
    // HTTP ?? ? ??????? scan/http.ts ? facts ??? usedBy?
    for (const route of module.routes ?? []) {
      const users = (route as RouteWithUsers).usedBy ?? [];
      for (const user of users) {
        const fromModule = moduleFromUnit(facts, user);
        if (fromModule && fromModule !== module.id) {
          edges.push({
            from: `module:${fromModule}`,
            to: `module:${module.id}`,
            kind: 'http',
            via: `${route.method} ${route.path}`,
            confidence: 0.85,
          });
        }
      }
    }
    // ????
    for (const dep of module.dependsOn ?? []) {
      if (!modules.includes(dep)) continue;
      if (edges.some((e) => e.from === `module:${module.id}` && e.to === `module:${dep}`)) continue;
      edges.push({
        from: `module:${module.id}`,
        to: `module:${dep}`,
        kind: 'code',
        via: 'dependsOn',
        confidence: 1,
      });
    }
  }

  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    edges,
    matrix: buildMatrix(modules, edges),
  };
}

/** ??????? */
export function buildMatrix(modules: string[], edges: Edge[]): ModuleMatrix {
  const index = new Map(modules.map((m, i) => [`module:${m}`, i]));
  const counts = modules.map(() => modules.map(() => 0));
  for (const edge of edges) {
    const from = index.get(edge.from);
    const to = index.get(edge.to);
    if (from !== undefined && to !== undefined) {
      counts[from]![to] = (counts[from]![to] ?? 0) + 1;
    }
  }
  return { modules, counts };
}

/** ?????????? */
function findTableOwner(facts: Facts, key: string): string | undefined {
  for (const module of facts.modules) {
    if ((module.tables ?? []).some((t) => t.key === key && t.belong === 'primary')) {
      return module.id;
    }
  }
  return undefined;
}

/** ????????????? */
function findUnitOwner(facts: Facts, unitId: string): string | undefined {
  for (const module of facts.modules) {
    if ((module.codeUnits ?? []).some((u) => u.id === unitId || u.fqn === unitId)) {
      return module.id;
    }
  }
  return undefined;
}

/** ????? id ????? */
function moduleFromUnit(facts: Facts, unitId: string): string | undefined {
  return findUnitOwner(facts, unitId) ?? facts.modules.find((m) => unitId.startsWith(`${m.id}/`))?.id;
}

/** ? usedBy ? Route ??????????? IR ?????? */
interface RouteWithUsers {
  usedBy?: string[];
}

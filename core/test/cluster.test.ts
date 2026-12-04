import { describe, expect, it } from 'vitest';
import { foundationRole, role, type Chain, type CodeUnit, type WorkspaceConfig } from '../src/kernel/ir/index.js';
import type { Link } from '../src/kernel/ir/link.js';
import { buildEntries } from '../src/kernel/taxonomy/entries.js';
import { buildChains } from '../src/kernel/taxonomy/chains.js';
import { buildCandidateDomains } from '../src/kernel/taxonomy/domains.js';
import { buildTaxonomy } from '../src/kernel/taxonomy/index.js';

/**
 * ★ 候选域（cluster）测试 —— 粗分类的核心。
 *
 *   粗分类的价值 = 把几百个单元收敛成几个可讨论的域候选。
 *   这里锁死收敛行为和信号强度。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ v2 语义变化
 * ══════════════════════════════════════════════════════════════
 *
 *   候选域**按工程分组** —— 每个工程独立分域，不跨工程合并。
 *   分类的抓手从 CodeUnit 换成 **Entry（入口）+ Chain（链路）**。
 */

// ── 测试夹具 ──

function unit(partial: Partial<CodeUnit> & Pick<CodeUnit, 'id' | 'file'>): CodeUnit {
  return {
    projectId: 'backend',
    stack: 'java',
    role: role('support'),
    fqn: partial.id.split(':').pop() ?? partial.id,
    kind: 'support',
    belong: 'primary',
    moduleCandidates: [],
    ...partial,
  };
}

const config: WorkspaceConfig = {
  version: 1,
  name: 'demo',
  projects: [
    { id: 'backend', path: '../backend' },
    { id: 'frontend', path: '../frontend' },
  ],
};

/**
 * 造一个后端入口链路：
 *   Controller(entry) → Service(business) → Mapper(persistence) → PO(entity)
 *
 * ★ 带上 `refs` —— Controller 引用 Service，
 *   这样 buildLinks 能产出 code 边，buildChains 才能把 Service 收进链路。
 */
function backendChain(input: {
  entryId: string;
  label: string;
  path: string;
  serviceId: string;
  table?: string;
}): { units: CodeUnit[]; chain: Chain } {
  const controller = unit({
    id: input.entryId,
    file: `src/main/java/com/x/${input.entryId.split(':').pop()}.java`,
    kind: 'controller',
    role: role('entry'),
    routes: [{ method: 'GET', path: input.path, handler: 'list', stack: 'java' }],
    refs: [{ kind: 'code', target: input.serviceId.split(':').pop()!, confidence: 0.9 }],
  });
  const service = unit({
    id: input.serviceId,
    file: 'src/main/java/com/x/SomeService.java',
    kind: 'service',
    role: role('function'),
    tables: input.table ? [{ key: input.table, belong: 'primary', via: 'orm' }] : undefined,
  });
  const chain: Chain = {
    id: input.entryId,
    projectId: 'backend',
    stack: 'java',
    entryId: input.entryId,
    label: input.label,
    path: input.path,
    method: 'GET',
    layers: [
      { unitId: controller.id, layer: 'entry', label: 'Ctrl', file: controller.file, next: [service.id] },
      { unitId: service.id, layer: 'function', label: 'Svc', file: service.file, next: [] },
    ],
    satellites: [],
  };
  return { units: [controller, service], chain };
}

/** 用 refs 生成 code 边。 */
function codeLinksOf(units: CodeUnit[]): Link[] {
  const links: Link[] = [];
  for (const u of units) {
    for (const ref of u.refs ?? []) {
      if (ref.kind !== 'code') continue;
      const target = units.find(
        (x) => (x.fqn.split('.').pop() ?? x.fqn) === ref.target.split('.').pop(),
      );
      if (!target) continue;
      links.push({
        from: u.id,
        to: target.id,
        kind: 'code',
        via: ref.target,
        confidence: ref.confidence ?? 0.8,
      });
    }
  }
  return links;
}

// ════════════════════════════════════════════════════════════
// buildEntries —— 入口抽取
// ════════════════════════════════════════════════════════════

describe('buildEntries —— 入口抽取', () => {
  it('后端 Controller 的每个 HTTP 方法 = 一个 endpoint 入口', () => {
    const units = [
      unit({
        id: 'backend:java:AgentController',
        file: 'src/AgentController.java',
        kind: 'controller',
        role: role('entry'),
        routes: [
          { method: 'GET', path: '/api/agent/models', handler: 'list', stack: 'java' },
          { method: 'POST', path: '/api/agent/models', handler: 'create', stack: 'java' },
        ],
      }),
    ];
    const entries = buildEntries(units);
    expect(entries).toHaveLength(2);
    expect(entries[0]!.kind).toBe('http');
    expect(entries[0]!.label).toBe('GET /api/agent/models');
    expect(entries[1]!.label).toBe('POST /api/agent/models');
  });

  it('前端路由抽成 route 入口', () => {
    const units = [
      unit({
        id: 'frontend:vue:router',
        projectId: 'frontend',
        stack: 'vue',
        file: 'src/router/index.ts',
        kind: 'config',
        role: role('entry'),
        routes: [{ method: 'GET', path: '/agent/models', handler: '/agent/models', stack: 'vue' }],
      }),
    ];
    const entries = buildEntries(units);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.kind).toBe('frontend-route');
    expect(entries[0]!.label).toBe('/agent/models');
  });

  it('★ 前端路由与后端接口通过路径对齐 → counterparts', () => {
    const units = [
      unit({
        id: 'frontend:vue:router',
        projectId: 'frontend',
        stack: 'vue',
        file: 'src/router/index.ts',
        role: role('entry'),
        routes: [{ method: 'GET', path: '/agent/models', handler: 'x', stack: 'vue' }],
      }),
      unit({
        id: 'backend:java:AgentController',
        file: 'src/AgentController.java',
        kind: 'controller',
        role: role('entry'),
        routes: [{ method: 'GET', path: '/api/agent/models', handler: 'list', stack: 'java' }],
      }),
    ];
    const entries = buildEntries(units);
    const fe = entries.find((e) => e.kind === 'frontend-route')!;
    const be = entries.find((e) => e.kind === 'http')!;
    expect(fe.counterparts).toContain(be.id);
    expect(be.counterparts).toContain(fe.id);
  });
});

// ════════════════════════════════════════════════════════════
// buildChains —— 纵向链路
// ════════════════════════════════════════════════════════════

describe('buildChains —— 纵向链路', () => {
  it('沿引用边收集各层单元', () => {
    const { units } = backendChain({
      entryId: 'backend:java:AgentController',
      label: 'GET /api/agent/models',
      path: '/api/agent/models',
      serviceId: 'backend:java:AgentService',
    });
    const links: Link[] = [
      {
        from: 'backend:java:AgentController',
        to: 'backend:java:AgentService',
        kind: 'code',
        confidence: 0.9,
      },
    ];
    const entries = buildEntries(units);
    const chains = buildChains({ links, entries, units });
    expect(chains).toHaveLength(1);
    expect(chains[0]!.layers.map((l) => l.layer)).toEqual(['entry', 'function']);
  });

  it('★ 旁挂单元挂在链路上（Redis / 工具类）', () => {
    const { units } = backendChain({
      entryId: 'backend:java:AgentController',
      label: 'GET /api/agent/models',
      path: '/api/agent/models',
      serviceId: 'backend:java:AgentService',
    });
    const redis = unit({
      id: 'backend:java:RedisClient',
      file: 'src/main/java/com/x/RedisClient.java',
      kind: 'support',
      role: foundationRole('cache'),
    });
    const allUnits = [...units, redis];
    const links: Link[] = [
      {
        from: 'backend:java:AgentController',
        to: 'backend:java:AgentService',
        kind: 'code',
        confidence: 0.9,
      },
      {
        from: 'backend:java:RedisClient',
        to: 'backend:java:AgentService',
        kind: 'code',
        confidence: 0.8,
      },
    ];
    const entries = buildEntries(allUnits);
    const chains = buildChains({ links, entries, units: allUnits });
    expect(chains).toHaveLength(1);
    const sat = chains[0]!.satellites;
    expect(sat).toHaveLength(1);
    expect(sat[0]!.unitId).toBe('backend:java:RedisClient');
    expect(sat[0]!.kind).toBe('cache');
  });
});

// ════════════════════════════════════════════════════════════
// buildCandidateDomains —— 候选域（按工程）
// ════════════════════════════════════════════════════════════

describe('buildCandidateDomains —— 按工程分域', () => {
  it('★ 候选域不跨工程', () => {
    // 前端一条链路，后端一条链路 —— 即使路径对得上也不合并
    const feUnits = [
      unit({
        id: 'frontend:vue:router',
        projectId: 'frontend',
        stack: 'vue',
        file: 'src/router/index.ts',
        role: role('entry'),
        routes: [{ method: 'GET', path: '/agent/models', handler: 'x', stack: 'vue' }],
      }),
    ];
    const be = backendChain({
      entryId: 'backend:java:AgentController',
      label: 'GET /api/agent/models',
      path: '/api/agent/models',
      serviceId: 'backend:java:AgentService',
    });

    const allUnits = [...feUnits, ...be.units];
    const links: Link[] = [
      {
        from: 'frontend:vue:router',
        to: 'backend:java:AgentController',
        kind: 'http',
        confidence: 0.95,
      },
    ];
    const entries = buildEntries(allUnits, { links });
    const chains = buildChains({ links, entries, units: allUnits });

    const { groups } = buildCandidateDomains({
      units: allUnits,
      chains,
      entries,
      links,
      config,
    });

    // 两个工程 → 两个域
    const projectIds = new Set(groups.map((g) => g.projectId));
    expect(projectIds.size).toBe(2);
    expect(groups).toHaveLength(2);
    // 每个域只含一个工程的链路
    for (const g of groups) {
      const chainProjects = new Set(
        chains.filter((c) => g.chainIds?.includes(c.id)).map((c) => c.projectId),
      );
      expect(chainProjects.size).toBe(1);
    }
  });

  it('共享表的链路合到同一个域', () => {
    const a = backendChain({
      entryId: 'backend:java:AgentController',
      label: 'GET /api/agent/models',
      path: '/api/agent/models',
      serviceId: 'backend:java:AgentService',
      table: 'agent_models',
    });
    const b = backendChain({
      entryId: 'backend:java:AgentMessageController',
      label: 'GET /api/agent/messages',
      path: '/api/agent/messages',
      serviceId: 'backend:java:AgentMessageService',
      table: 'agent_messages',
    });

    const allUnits = [...a.units, ...b.units];
    const entries = buildEntries(allUnits);
    const chains = buildChains({ links: codeLinksOf(allUnits), entries, units: allUnits });
    const links: Link[] = allUnits
      .filter((u) => u.tables?.length)
      .map((u) => ({
        from: u.id,
        to: `db:${u.tables![0]!.key}`,
        kind: 'table' as const,
        confidence: 0.95,
      }));

    const { groups } = buildCandidateDomains({
      units: allUnits,
      chains,
      entries,
      links,
      config,
    });
    // agent_* 前缀 → 一个域
    expect(groups).toHaveLength(1);
    expect(groups[0]!.unitCount).toBe(4);
    expect(groups[0]!.chainIds).toHaveLength(2);
  });

  it('不同前缀的表不合并', () => {
    const a = backendChain({
      entryId: 'backend:java:FundController',
      label: 'GET /api/fund/basic',
      path: '/api/fund/basic',
      serviceId: 'backend:java:FundService',
      table: 'fundamental_daily_basic',
    });
    const b = backendChain({
      entryId: 'backend:java:NewsController',
      label: 'GET /api/news/list',
      path: '/api/news/list',
      serviceId: 'backend:java:NewsService',
      table: 'news_article',
    });

    const allUnits = [...a.units, ...b.units];
    const entries = buildEntries(allUnits);
    const chains = buildChains({ links: codeLinksOf(allUnits), entries, units: allUnits });
    const links: Link[] = allUnits
      .filter((u) => u.tables?.length)
      .map((u) => ({
        from: u.id,
        to: `db:${u.tables![0]!.key}`,
        kind: 'table' as const,
        confidence: 0.95,
      }));

    const { groups } = buildCandidateDomains({
      units: allUnits,
      chains,
      entries,
      links,
      config,
    });
    expect(groups).toHaveLength(2);
  });

  it('角色画像区分入口 / 核心 / 存储', () => {
    const a = backendChain({
      entryId: 'backend:java:AgentController',
      label: 'GET /api/agent/models',
      path: '/api/agent/models',
      serviceId: 'backend:java:AgentService',
      table: 'agent_models',
    });
    const allUnits = [...a.units];
    const entries = buildEntries(allUnits);
    const chains = buildChains({ links: codeLinksOf(allUnits), entries, units: allUnits });
    const links: Link[] = [
      {
        from: 'backend:java:AgentService',
        to: 'db:agent_models',
        kind: 'table',
        confidence: 0.95,
      },
    ];

    const { groups } = buildCandidateDomains({
      units: allUnits,
      chains,
      entries,
      links,
      config,
    });
    expect(groups).toHaveLength(1);
    const g = groups[0]!;
    expect(g.roles?.entrypoint?.length).toBeGreaterThan(0);
    expect(g.roles?.core?.length).toBeGreaterThan(0);
  });

  it('置信度在 0-1 之间', () => {
    const a = backendChain({
      entryId: 'backend:java:AgentController',
      label: 'GET /api/agent/models',
      path: '/api/agent/models',
      serviceId: 'backend:java:AgentService',
    });
    const allUnits = [...a.units];
    const entries = buildEntries(allUnits);
    const chains = buildChains({ links: codeLinksOf(allUnits), entries, units: allUnits });

    const { groups } = buildCandidateDomains({
      units: allUnits,
      chains,
      entries,
      links: [],
      config,
    });
    const conf = groups[0]!.confidence!;
    expect(conf).toBeGreaterThan(0);
    expect(conf).toBeLessThanOrEqual(1);
  });

  it('保留成员 id 列表，供精确展开', () => {
    const a = backendChain({
      entryId: 'backend:java:AgentController',
      label: 'GET /api/agent/models',
      path: '/api/agent/models',
      serviceId: 'backend:java:AgentService',
    });
    const allUnits = [...a.units];
    const entries = buildEntries(allUnits);
    const chains = buildChains({ links: codeLinksOf(allUnits), entries, units: allUnits });

    const { groups } = buildCandidateDomains({
      units: allUnits,
      chains,
      entries,
      links: [],
      config,
    });
    expect(groups[0]!.unitIds).toHaveLength(2);
  });
});

// ════════════════════════════════════════════════════════════
// buildTaxonomy —— 主维度
// ════════════════════════════════════════════════════════════

describe('buildTaxonomy —— 主维度', () => {
  it('cluster 是主维度且排在最前', () => {
    const units: CodeUnit[] = [unit({ id: 'backend:java:A', file: 'src/A.java' })];
    const tax = buildTaxonomy(units, config, { links: [] });
    expect(tax.dimensions.find((d) => d.id === 'cluster')?.primary).toBe(true);
    // 其它维度不是主维度
    expect(tax.dimensions.find((d) => d.id === 'layer')?.primary).toBeUndefined();
  });

  it('cluster 组排在其它维度之前', () => {
    const a = backendChain({
      entryId: 'backend:java:AgentController',
      label: 'GET /api/agent/models',
      path: '/api/agent/models',
      serviceId: 'backend:java:AgentService',
    });
    const allUnits = [...a.units];
    const entries = buildEntries(allUnits);
    const chains = buildChains({ links: codeLinksOf(allUnits), entries, units: allUnits });

    const tax = buildTaxonomy(allUnits, config, { links: codeLinksOf(allUnits), entries, chains });
    expect(tax.groups[0]!.dimension).toBe('cluster');
  });

  it('没有链路时 cluster 为空，但其它维度照常产出', () => {
    const units: CodeUnit[] = [
      unit({
        id: 'backend:java:A',
        file: 'src/main/java/com/x/controller/A.java',
        kind: 'controller',
        role: role('entry'),
      }),
    ];
    const tax = buildTaxonomy(units, config, { links: [] });
    expect(tax.groups.filter((g) => g.dimension === 'cluster')).toHaveLength(0);
    expect(tax.groups.filter((g) => g.dimension === 'layer').length).toBeGreaterThan(0);
  });
});

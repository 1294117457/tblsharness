import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scanWorkspace } from '../src/kernel/scan/index.js';
import { buildLinks } from '../src/kernel/scan/links.js';
import type { WorkspaceConfig } from '../src/kernel/ir/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureRoot = path.join(here, 'fixtures', 'golden-ws');

const goldenWorkspace: WorkspaceConfig = {
  version: 1,
  name: 'golden-ws',
  projects: [
    { id: 'java-backend', name: 'Java Backend', path: 'java-backend', scan: { stacks: ['java'] } },
    { id: 'py-service', name: 'Python Service', path: 'py-service', scan: { stacks: ['python'] } },
    { id: 'vue-frontend', name: 'Vue Frontend', path: 'vue-frontend', scan: { stacks: ['vue'] } },
    { id: 'react-frontend', name: 'React Frontend', path: 'react-frontend', scan: { stacks: ['react'] } },
  ],
  databases: [],
  modules: [{ id: 'order', name: 'Order', paths: [] }],
  standards: [],
  staleDays: 14,
};

describe('P0 Golden Snapshot —— 多技术栈扫描与分类回归基线', () => {
  it('Java / Python / Vue / React 混合工作区扫描产物与黄金快照一致', async () => {
    const facts = await scanWorkspace(fixtureRoot, goldenWorkspace);
    const links = buildLinks(facts.units ?? [], { dbIds: [] });

    const normalized = {
      units: [...(facts.units ?? [])]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((u) => ({
          id: u.id,
          stack: u.stack,
          file: u.file,
          role: u.role,
          routes: (u.routes ?? [])
            .map((r) => `${r.method} ${r.path} -> ${r.handler ?? ''}`)
            .sort(),
          tables: (u.tables ?? []).map((t) => t.key).sort(),
          methods: (u.methods ?? []).map((m) => m.name).sort(),
          methodRoles: Object.entries(u.methodRoles ?? {})
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([methodId, mr]) => ({
              methodId,
              role: mr.role,
              status: mr.status,
              helper: mr.helper,
            })),
        })),
      implSources: facts.implSources ?? {},
      entries: [...(facts.entries ?? [])]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((e) => ({
          id: e.id,
          kind: e.kind,
          path: e.path,
          method: e.method,
          ownerUnitId: e.ownerUnitId,
          handler: e.handler,
        })),
      chains: [...(facts.chains ?? [])]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((c) => ({
          id: c.id,
          entryId: c.entryId,
          layers: c.layers.map((l) => `${l.layer}:${l.unitId}`),
          data: (c.data ?? []).map((d) => d.unitId).sort(),
        })),
      links: [...links]
        .sort((a, b) => `${a.kind}:${a.from}:${a.to}:${a.note ?? ''}`.localeCompare(`${b.kind}:${b.from}:${b.to}:${b.note ?? ''}`))
        .map((l) => ({
          kind: l.kind,
          from: l.from,
          to: l.to,
          note: l.note,
          tableKey: l.tableKey,
        })),
    };

    expect(normalized).toMatchSnapshot();
  });
});

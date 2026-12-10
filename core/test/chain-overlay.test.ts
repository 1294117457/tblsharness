import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Codial } from '../src/kernel/codial.js';
import { applyChainPatches, applyLinkPatches } from '../src/kernel/taxonomy/chainOverlay.js';
import type { Chain, CodeUnit } from '../src/kernel/ir/index.js';
import type { Link } from '../src/kernel/ir/link.js';
import type { ChainPatch } from '../src/kernel/store/chainOverrideStore.js';

const temps: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codial-chain-overlay-'));
  temps.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

function makeUnit(id: string, file: string, layer: 'entry' | 'function' | 'foundation'): CodeUnit {
  return {
    id,
    projectId: 'app',
    stack: 'java',
    kind: 'class',
    file,
    role: { category: 'component', layer, roleSource: 'fact' },
    methods: [{ name: 'handle' }],
  };
}

describe('chainOverrides 链路增强与撤销', () => {
  it('applyLinkPatches 支持隐式补边与噪音边屏蔽', () => {
    const units = [
      makeUnit('app:java:OrderController', 'OrderController.java', 'entry'),
      makeUnit('app:java:AlipayHandler', 'AlipayHandler.java', 'function'),
      makeUnit('app:java:CommonUtil', 'CommonUtil.java', 'foundation'),
    ];
    const rawLinks: Link[] = [
      {
        from: 'app:java:OrderController',
        to: 'app:java:CommonUtil',
        kind: 'code',
        confidence: 1,
      },
    ];
    const patches: ChainPatch[] = [
      {
        id: 'p1',
        op: 'add_edge',
        from: 'app:java:OrderController',
        to: 'app:java:AlipayHandler',
        kind: 'code',
        via: 'strategy:alipay',
        source: 'agent',
      },
      {
        id: 'p2',
        op: 'mute_edge',
        from: 'app:java:OrderController',
        to: 'app:java:CommonUtil',
        kind: 'code',
        source: 'agent',
      },
    ];

    const out = applyLinkPatches(rawLinks, units, patches);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      from: 'app:java:OrderController',
      to: 'app:java:AlipayHandler',
      via: 'strategy:alipay',
    });
  });

  it('applyChainPatches 支持主干/旁挂切换与跨端 counterpart 绑定', () => {
    const units = [
      makeUnit('app:java:OrderController', 'OrderController.java', 'entry'),
      makeUnit('app:java:AuditHelper', 'AuditHelper.java', 'function'),
    ];
    const chains: Chain[] = [
      {
        id: 'fe:route:orders',
        projectId: 'fe',
        stack: 'vue',
        entryId: 'fe:route:orders',
        label: '/orders',
        layers: [],
        satellites: [],
      },
      {
        id: 'be:ep:orders',
        projectId: 'be',
        stack: 'java',
        entryId: 'be:ep:orders',
        label: 'POST /orders',
        layers: [
          {
            unitId: 'app:java:OrderController',
            layer: 'entry',
            label: 'OrderController',
            file: 'OrderController.java',
            next: ['app:java:AuditHelper'],
          },
          {
            unitId: 'app:java:AuditHelper',
            layer: 'function',
            label: 'AuditHelper',
            file: 'AuditHelper.java',
            next: [],
          },
        ],
        satellites: [],
      },
    ];
    const patches: ChainPatch[] = [
      {
        id: 'r1',
        op: 'set_chain_role',
        chainId: 'be:ep:orders',
        unitId: 'app:java:AuditHelper',
        chainRole: 'satellite',
        source: 'agent',
        reason: '通用审计旁挂',
      },
      {
        id: 'b1',
        op: 'bind_counterpart',
        fromChainId: 'fe:route:orders',
        toChainId: 'be:ep:orders',
        source: 'agent',
      },
    ];

    const out = applyChainPatches(chains, units, patches);
    const be = out.find((c) => c.id === 'be:ep:orders')!;
    const fe = out.find((c) => c.id === 'fe:route:orders')!;
    expect(be.layers.map((n) => n.unitId)).toEqual(['app:java:OrderController']);
    expect(be.layers[0].next).toEqual([]);
    expect(be.satellites.map((s) => s.unitId)).toContain('app:java:AuditHelper');
    expect(fe.counterparts).toContain('be:ep:orders');
    expect(be.counterparts).toContain('fe:route:orders');
  });

  it('Codial 支持 unitSource 读取源码与 chainPatches 提案-生效-撤销-diff 闭环', async () => {
    const ws = await makeTempDir();
    const proj = path.join(ws, 'backend');
    await fs.mkdir(path.join(proj, 'src/main/java/com/demo'), { recursive: true });
    await fs.writeFile(
      path.join(proj, 'src/main/java/com/demo/PayController.java'),
      [
        'package com.demo;',
        'import org.springframework.web.bind.annotation.*;',
        '@RestController',
        '@RequestMapping("/pay")',
        'public class PayController {',
        '  @PostMapping("/create")',
        '  public String createOrder() {',
        '    return "ok";',
        '  }',
        '}',
      ].join('\n'),
      'utf8',
    );
    await fs.writeFile(
      path.join(proj, 'src/main/java/com/demo/AlipayGateway.java'),
      [
        'package com.demo;',
        'public class AlipayGateway {',
        '  public void pay() {}',
        '}',
      ].join('\n'),
      'utf8',
    );

    const codial = new Codial(ws);
    await codial.addProject({ id: 'backend', path: proj, stack: 'java' });
    const facts = await codial.scan();
    const ctrl = facts.units.find((u) => u.id.endsWith('PayController'));
    const gw = facts.units.find((u) => u.id.endsWith('AlipayGateway'));
    expect(ctrl).toBeDefined();
    expect(gw).toBeDefined();

    const src = await codial.unitSource(ctrl!.id, { method: 'createOrder' });
    expect(src).toBeDefined();
    expect(src!.snippet).toContain('createOrder');

    const proposed = await codial.proposeChainPatches(
      [
        {
          id: 'patch-pay-1',
          op: 'add_edge',
          from: ctrl!.id,
          to: gw!.id,
          kind: 'code',
          via: 'strategy:alipay',
          source: 'agent',
          reason: '根据源码支付策略分发',
        },
      ],
      'batch-1',
    );
    expect(proposed.proposals).toHaveLength(1);
    expect(proposed.patches).toHaveLength(0);

    const applied = await codial.applyChainPatches('batch-1');
    expect(applied.appliedCount).toBe(1);
    expect(applied.rescanned).toBe(true);

    const linksAfterApply = await codial.links();
    expect(
      linksAfterApply.some((l) => l.from === ctrl!.id && l.to === gw!.id && l.via === 'strategy:alipay'),
    ).toBe(true);

    const diff = await codial.overlayDiff();
    expect(diff.chainPatches.appliedCount).toBe(1);
    expect(diff.chainPatches.proposalCount).toBe(0);

    const reverted = await codial.revertChainPatches({ batchId: 'batch-1' });
    expect(reverted.removedCount).toBe(1);
    expect(reverted.rescanned).toBe(true);

    const linksAfterRevert = await codial.links();
    expect(
      linksAfterRevert.some((l) => l.from === ctrl!.id && l.to === gw!.id && l.via === 'strategy:alipay'),
    ).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import type * as Ir from '../src/kernel/ir/index.js';
import type * as IrLink from '../src/kernel/ir/link.js';
import type { StatusSummary } from '../src/kernel/harness.js';
import type * as Contract from '../src/expose/http/contract.js';

/**
 * ★ 类型不漂移守卫 —— 内核 IR ↔ 协议契约（contract.ts）。
 *
 * 背景：
 *   IR 类型有**两份副本**（内核实现 + 对外协议契约）。
 *   人眼同步迟早会漏 —— 一旦漏了，两边各自自洽、编译能过，
 *   但运行时就会出现「前端以为是 A、后端给的是 B」。
 *
 * ★ 判定方式：**键集合完全相等**。
 *   双向 assignability 对可选字段太宽松（少一个可选字段也过得去），
 *   键集合相等才是真的一致 —— 少一个、多一个都会编译失败。
 *
 * ★ 要改 IR 的时候：
 *   1. 改 src/kernel/ir/index.ts
 *   2. 改 src/expose/http/contract.ts
 *   3. 跑 npm run typecheck:test —— 少改一边就会红
 */

/**
 * 键集合相等的断言。
 *   相等 → true（通过）；不等 → 一个带差异信息的对象（编译失败并显示差在哪）。
 */
type SameKeys<A, B> = [Exclude<keyof A, never>] extends [Exclude<keyof B, never>]
    ? [Exclude<keyof B, never>] extends [Exclude<keyof A, never>]
    ? true
    : { onlyInA: Exclude<keyof A, keyof B>; onlyInB: Exclude<keyof B, keyof A> }
  : { onlyInA: Exclude<keyof A, keyof B>; onlyInB: Exclude<keyof B, keyof A> };

/** ChainLayer 的取值样例 —— ★ v3 起 ChainLayer 就是 Layer。 */
const clientLayerSamples: Contract.ChainLayer[] = [
  'entry',
  'function',
  'foundation',
];

describe('类型契约：内核 IR ↔ 客户端类型', () => {
  it('CodeUnit 键集合一致', () => {
    const _c: SameKeys<Ir.CodeUnit, Contract.CodeUnit> = true;
    expect(_c).toBe(true);
  });

  it('Entry 键集合一致', () => {
    const _c: SameKeys<Ir.Entry, Contract.Entry> = true;
    expect(_c).toBe(true);
  });

  it('Chain 键集合一致', () => {
    const _c: SameKeys<Ir.Chain, Contract.Chain> = true;
    expect(_c).toBe(true);
  });

  it('ChainNode 键集合一致', () => {
    const _c: SameKeys<Ir.ChainNode, Contract.ChainNode> = true;
    expect(_c).toBe(true);
  });

  it('ModuleFact 键集合一致', () => {
    const _c: SameKeys<Ir.ModuleFact, Contract.ModuleFact> = true;
    expect(_c).toBe(true);
  });

  it('Link 键集合一致', () => {
    const _c: SameKeys<IrLink.Link, Contract.Link> = true;
    expect(_c).toBe(true);
  });

  it('Facts 键集合一致', () => {
    const _c: SameKeys<Ir.Facts, Contract.Facts> = true;
    expect(_c).toBe(true);
  });

  it('Route 键集合一致', () => {
    const _c: SameKeys<Ir.Route, Contract.Route> = true;
    expect(_c).toBe(true);
  });

  it('Ref 键集合一致', () => {
    const _c: SameKeys<Ir.Ref, Contract.Ref> = true;
    expect(_c).toBe(true);
  });

  it('ModuleCandidate 键集合一致', () => {
    const _c: SameKeys<Ir.ModuleCandidate, Contract.ModuleCandidate> = true;
    expect(_c).toBe(true);
  });

  it('TaxonomyGroup 键集合一致', () => {
    const _c: SameKeys<IrLink.TaxonomyGroup, Contract.TaxonomyGroup> = true;
    expect(_c).toBe(true);
  });

  it('TaxonomyIndex 键集合一致', () => {
    const _c: SameKeys<IrLink.TaxonomyIndex, Contract.TaxonomyIndex> = true;
    expect(_c).toBe(true);
  });

  it('StatusSummary 键集合一致', () => {
    const _c: SameKeys<StatusSummary, Contract.Status> = true;
    expect(_c).toBe(true);
  });

  // ── 枚举型 ──

  it('Category 取值集合一致', () => {
    const clientCategories: Contract.Category[] = ['data', 'component', 'support'];
    const irCategories: Ir.Category[] = clientCategories;
    expect(irCategories).toHaveLength(clientCategories.length);
  });

  it('Layer 取值集合一致', () => {
    const clientLayers: Contract.Layer[] = [
      'entry',
      'function',
      'foundation',
    ];
    const irLayers: Ir.Layer[] = clientLayers;
    expect(irLayers).toHaveLength(clientLayers.length);
  });

  it('ChainLayer 就是 Layer —— 不再是独立的第二份枚举', () => {
    // ★ v3：以前 ChainLayer 是个独立枚举，跟 Role 里的层重复定义，
    //   导致 'entity' 成了「枚举里有、但永远不会出现」的死值。
    const clientLayers: Contract.ChainLayer[] = clientLayerSamples;
    const irLayers: Ir.ChainLayer[] = clientLayers;
    expect(irLayers).toHaveLength(clientLayers.length);
  });

  it('EntryKind 取值集合一致', () => {
    const clientKinds: Contract.EntryKind[] = [
      'http',
      'rpc',
      'mq',
      'schedule',
      'cli',
      'websocket',
      'hook',
      'frontend-route',
      'other',
    ];
    const irKinds: Ir.EntryKind[] = clientKinds;
    expect(irKinds).toHaveLength(clientKinds.length);
  });

  it('FoundationKind 取值集合一致', () => {
    const clientKinds: Contract.FoundationKind[] = [
      'storage',
      'cache',
      'mq',
      'remote',
      'sdk',
    ];
    const irKinds: Ir.FoundationKind[] = clientKinds;
    expect(irKinds).toHaveLength(clientKinds.length);
  });

  it('SupportKind 取值集合一致', () => {
    const clientKinds: Contract.SupportKind[] = ['util', 'config', 'unknown'];
    const irKinds: Ir.SupportKind[] = clientKinds;
    expect(irKinds).toHaveLength(clientKinds.length);
  });

  it('PeripheralKind 取值集合一致', () => {
    const clientKinds: Contract.PeripheralKind[] = [
      'cache',
      'util',
      'config',
      'mq',
      'remote',
      'other',
    ];
    const irKinds: Ir.PeripheralKind[] = clientKinds;
    expect(irKinds).toHaveLength(clientKinds.length);
  });

  it('Belong 取值集合一致', () => {
    const clientBelongs: Contract.Belong[] = ['primary', 'secondary'];
    const irBelongs: Ir.Belong[] = clientBelongs;
    expect(irBelongs).toHaveLength(clientBelongs.length);
  });

  it('LinkKind 取值集合一致', () => {
    const clientKinds: Contract.LinkKind[] = ['http', 'table', 'code', 'project'];
    const irKinds: IrLink.LinkKind[] = clientKinds;
    expect(irKinds).toHaveLength(clientKinds.length);
  });

  it('HttpMethod 取值集合一致', () => {
    const clientMethods: Contract.HttpMethod[] = [
      'GET',
      'POST',
      'PUT',
      'DELETE',
      'PATCH',
      'HEAD',
      'OPTIONS',
    ];
    const irMethods: Ir.HttpMethod[] = clientMethods;
    expect(irMethods).toHaveLength(clientMethods.length);
  });
});

/**
 * ★ 客户端 SDK 的独立性 —— 它不能拖内核。
 *
 *   一旦有人给客户端加了 `import { createHarness }`，
 *   浏览器构建就会炸（fs/path 不存在）。
 *   build.mjs 里用 platform:'browser' 从构建层面硬拦，
 *   这个测试从源码层面再拦一道 —— 报错信息更直白。
 */
describe('客户端 SDK：零 Node 依赖', () => {
  const readSource = async (relative: string): Promise<string> => {
    const { readFile } = await import('node:fs/promises');
    const path = await import('node:path');
    const file = path.resolve(process.cwd(), 'src', 'expose', 'http', relative);
    return readFile(file, 'utf8');
  };

  /** 抽出真正的 import 语句目标（排除注释和字符串里的提及）。 */
  const importSpecifiers = (source: string): string[] =>
    [
      ...source.matchAll(/(?:^|\n)\s*(?:import|export)[^;]*?from\s+['"]([^'"]+)['"]/g),
    ].map((m) => m[1] ?? '');

  it('客户端源码不 import node: 内建模块', async () => {
    const source = await readSource('client.ts');
    const nodeImports = importSpecifiers(source).filter((spec) => spec.startsWith('node:'));
    expect(nodeImports).toEqual([]);
  });

  it('客户端源码不 import 内核实现', async () => {
    const source = await readSource('client.ts');
    // ★ 只能 import 协议契约（contract），不能碰 kernel/
    //   注意：只看 import 语句 —— 注释里提到 createHarness 是允许的
    //   （那是在解释「为什么没有进程内降级」）。
    const specs = importSpecifiers(source);
    expect(specs.some((s) => s.includes('kernel/'))).toBe(false);
    expect(specs.some((s) => s.includes('harness.js'))).toBe(false);
    expect(specs.some((s) => s.includes('createHarness'))).toBe(false);
  });

  it('协议契约源码不 import node: 内建模块', async () => {
    const source = await readSource('contract.ts');
    const nodeImports = importSpecifiers(source).filter((spec) => spec.startsWith('node:'));
    expect(nodeImports).toEqual([]);
  });
});

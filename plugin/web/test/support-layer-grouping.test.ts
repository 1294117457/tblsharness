import { describe, expect, it } from 'vitest';
import { buildProjectTree, CATEGORY_META } from '../src/components/projectTree';
import type { CodeUnit } from '../src/api/types';

/**
 * ══════════════════════════════════════════════════════════════
 * ★★★ v22：支撑层分组 —— 和入口 / 功能 / 基础层**完全同构**
 * ══════════════════════════════════════════════════════════════
 *
 * 旧行为（v10 ~ v21）：支撑层走 `groupByPackage`（按包分组）——
 *   组里只有「单元项」，**方法一个都没有**：
 *
 *   支撑层
 *   ▸ collect/util            ← 包
 *       TimeSpecResolver      ← 类（只有类名）
 *       CollectorCall         ← 类（只有类名）
 *
 *   ★ 用户原话：
 *     「当前支持层为什么都是显示对应目录有什么类呢，
 *       应该最终选中是支撑类的方法吧，类似入口层那样」
 *
 * 新行为（v22）：一个类一组，组内列方法 ——
 *
 *   支撑层
 *   ▸ TimeSpecResolver       (2 个方法)
 *       resolve()
 *       parse()
 *   ▸ CollectorCall          (1 个方法)
 *       invoke()
 *
 * ★ 关键约束：
 *   ① **没有方法的类也要显示**（支撑层里大量 `*Config` / `*Test`）
 *   ② 方法项的 id 是 `<unitId>#<method>` —— 和画布节点 id 同构
 *   ③ 分组依据是 `'unit'`（不再是 `'package'`）
 */

/** 一个支撑层单元（横切工具 / 配置 / 公共组件）。 */
function supportUnit(
  className: string,
  methods: { name: string; params?: { name: string; type: string }[]; returns?: string }[] = [],
): CodeUnit {
  return {
    id: `backend:java:${className}`,
    projectId: 'backend',
    stack: 'java',
    // ★ 支撑层 = category 'support' 且 **不占层**（`role.layer` 是 undefined）
    role: { category: 'support', roleSource: 'fact' },
    fqn: `com.attribution.common.util.${className}`,
    file: `attribution-common/src/main/java/com/attribution/common/util/${className}.java`,
    kind: 'support',
    belong: 'primary',
    methods,
  } as CodeUnit;
}

/** 一个功能层 Service —— 用来验证「支撑层不会把别的层拉进来」。 */
function functionService(className: string): CodeUnit {
  return {
    id: `backend:java:${className}`,
    projectId: 'backend',
    stack: 'java',
    role: { category: 'component', layer: 'function', roleSource: 'fact' },
    fqn: `com.attribution.auth.service.${className}`,
    file: `attribution-auth/src/main/java/com/attribution/auth/service/${className}.java`,
    kind: 'service',
    belong: 'primary',
    methods: [{ name: 'list' }],
  } as CodeUnit;
}

describe('v22 支撑层分组 —— 一个类一组，组内列方法', () => {
  it('每个支撑类是一独立的组，不再按包分组', () => {
    const units = [
      supportUnit('TimeSpecResolver', [{ name: 'resolve' }]),
      supportUnit('CollectorCall', [{ name: 'invoke' }]),
    ];
    const tree = buildProjectTree({ projectId: 'backend', units, entries: [] });

    const sup = tree.categories.find((c) => c.category === 'support')!;
    expect(sup.groups.length).toBe(2);
    // ★ 组标题是**类名**，不是包路径
    expect(sup.groups.map((g) => g.label).sort()).toEqual([
      'CollectorCall',
      'TimeSpecResolver',
    ]);
    // ★ 分组依据是「类」
    expect(sup.groups.every((g) => g.by === 'unit')).toBe(true);
  });

  it('组内列的是方法，方法带签名（与功能层同构）', () => {
    const units = [
      supportUnit('TimeSpecResolver', [
        { name: 'resolve', params: [{ name: 'spec', type: 'String' }], returns: 'Duration' },
        { name: 'parse', params: [], returns: 'TimeSpec' },
      ]),
    ];
    const tree = buildProjectTree({ projectId: 'backend', units, entries: [] });

    const sup = tree.categories.find((c) => c.category === 'support')!;
    const group = sup.groups[0]!;

    // ★★★ v32：组内第一项是**类项**
    expect(group.items.length).toBe(3);
    expect(group.items[0]!.kind).toBe('unit');
    expect(group.items[0]!.label).toBe('TimeSpecResolver');

    expect(group.items[1]!.kind).toBe('method');
    expect(group.items[1]!.label).toBe('resolve()');
    expect(group.items[1]!.signature).toBe('resolve(String): Duration');
    expect(group.items[1]!.returns).toBe('Duration');
    // ★ 方法项要指回它所属的单元
    expect(group.items[1]!.unitId).toBe('backend:java:TimeSpecResolver');
    // ★ 分类是 support（不是 function —— 否则图标/颜色会错）
    expect(group.items[1]!.category).toBe('support');
  });

  it('方法项的 id 带 `#` —— 与画布方法节点 id 同构', () => {
    const units = [supportUnit('TimeSpecResolver', [{ name: 'resolve' }])];
    const tree = buildProjectTree({ projectId: 'backend', units, entries: [] });

    const sup = tree.categories.find((c) => c.category === 'support')!;
    // ★ 内核按 id 里有没有 `#` 判断走方法级 BFS 还是类级 BFS
    //   第 0 项是**类项**（不带 `#`），第 1 项才是方法项
    expect(sup.groups[0]!.items[0]!.id).toBe('backend:java:TimeSpecResolver');
    expect(sup.groups[0]!.items[1]!.id).toBe('backend:java:TimeSpecResolver#resolve');
  });

  it('组副标题显示方法数', () => {
    const units = [
      supportUnit('TimeSpecResolver', [{ name: 'resolve' }, { name: 'parse' }, { name: 'of' }]),
    ];
    const tree = buildProjectTree({ projectId: 'backend', units, entries: [] });

    const sup = tree.categories.find((c) => c.category === 'support')!;
    expect(sup.groups[0]!.sub).toBe('3 个方法');
  });

  it('★ 没有方法的支撑类**也要显示**（只显示类名 + 文件路径）', () => {
    // 支撑层里大量「只有类型定义 / 注解 / 配置」的单元 ——
    // 隐藏了就等于「工程里有个东西，但看不见」。
    const units = [supportUnit('AgentModelConfig'), supportUnit('AuthCoverageTest')];
    const tree = buildProjectTree({ projectId: 'backend', units, entries: [] });

    const sup = tree.categories.find((c) => c.category === 'support')!;
    expect(sup.groups.length).toBe(2);
    expect(sup.groups.map((g) => g.label).sort()).toEqual([
      'AgentModelConfig',
      'AuthCoverageTest',
    ]);
    // ★ 不列空方法区 —— 但**类项**还在（v32）
    expect(sup.groups[0]!.items.length).toBe(1);
    expect(sup.groups[0]!.items[0]!.kind).toBe('unit');
    // ★ 副标题退回文件路径
    expect(sup.groups[0]!.sub).toContain('.java');
  });

  it('★ v32：支撑层组内 = 1 个类项 + 若干方法项', () => {
    // ★ v22 之前支撑层组里是 `kind: 'unit'` 的项（只有类名）；
    //   v22 改成「组本身就是类，组内全是方法项」；
    //   ★ v32 又加回了**类项**（排第一）——
    //     因为 UML 的类关系（继承 / 组合 / 聚合）
    //     只有以类为中心时才画得出来。
    const units = [supportUnit('TimeSpecResolver', [{ name: 'resolve' }])];
    const tree = buildProjectTree({ projectId: 'backend', units, entries: [] });

    const sup = tree.categories.find((c) => c.category === 'support')!;
    const items = sup.groups[0]!.items;
    expect(items[0]!.kind).toBe('unit');
    expect(items.slice(1).every((i) => i.kind === 'method')).toBe(true);
  });

  it('支撑层与功能层互不串扰', () => {
    const units = [
      supportUnit('TimeSpecResolver', [{ name: 'resolve' }]),
      functionService('RoleService'),
    ];
    const tree = buildProjectTree({ projectId: 'backend', units, entries: [] });

    const sup = tree.categories.find((c) => c.category === 'support')!;
    const fn = tree.categories.find((c) => c.category === 'function')!;

    expect(sup.groups.map((g) => g.label)).toEqual(['TimeSpecResolver']);
    expect(fn.groups.map((g) => g.label)).toEqual(['RoleService']);
  });

  it('支撑层计数口径与其它三层一致（数单元 / 类的个数）', () => {
    const units = [
      supportUnit('TimeSpecResolver', [{ name: 'resolve' }]),
      supportUnit('CollectorCall', [{ name: 'invoke' }]),
      supportUnit('EmptyConfig'),
    ];
    const tree = buildProjectTree({ projectId: 'backend', units, entries: [] });

    const sup = tree.categories.find((c) => c.category === 'support')!;
    // ★ 数的是**类**的个数（不是方法数）
    expect(sup.count).toBe(3);
  });
});

// ══════════════════════════════════════════════════════════
// ★★★ v23：分类顺序 —— 数据体垫底
// ══════════════════════════════════════════════════════════
//
// ★ 用户原话：
//   「左侧工程目录中，数据体这个目录放最下方，
//     顺序为：入口、功能、基础、支撑、数据体」
//
// ★ 顺序：入口 → 功能 → 基础设施 → 支撑层 → 数据体
//
// ★ 为什么数据体垫底：
//   它是**层间流动的载体**，不是链路上的一个环节。
//   前四个是「工程由哪些层构成」（纵向分工），
//   数据体是「层与层之间传什么」（横向载体）。
describe('v23 分类顺序 —— 入口、功能、基础、支撑、未分类、数据体', () => {
  it('分类数组的顺序就是约定的那一条', () => {
    const tree = buildProjectTree({ projectId: 'backend', units: [], entries: [] });

    // ★★★ v25：新增「未分类」，放在支撑层与数据体之间 ——
    //   它比数据体更需要用户注意力（「这些我们还不知道」）。
    expect(tree.categories.map((c) => c.category)).toEqual([
      'entry',
      'function',
      'foundation',
      'support',
      'unclassified',
      'data',
    ]);
  });

  it('★ 每个分类的 label / hint / icon 三者一致（不能张冠李戴）', () => {
    // ★ v23 之前这里用 `CATEGORY_META[3]!.hint` 这种**下标**取提示 ——
    //   一旦调整 `CATEGORY_META` 的顺序，hint/icon 就会指向别的分类。
    //   现在改成「按 category 查表」，顺序由表决定。
    const tree = buildProjectTree({ projectId: 'backend', units: [], entries: [] });

    for (const cat of tree.categories) {
      const meta = CATEGORY_META.find((m) => m.category === cat.category)!;
      expect(cat.label).toBe(meta.label);
      expect(cat.hint).toBe(meta.hint);
      expect(cat.icon).toBe(meta.icon);
    }
  });

  it('★ 每个分类的分组落到了正确的分类里', () => {
    const units = [
      supportUnit('TimeSpecResolver', [{ name: 'resolve' }]),
      functionService('RoleService'),
    ];
    const tree = buildProjectTree({ projectId: 'backend', units, entries: [] });

    const sup = tree.categories.find((c) => c.category === 'support')!;
    const fn = tree.categories.find((c) => c.category === 'function')!;
    // ★ 换顺序不能把分组弄丢
    expect(sup.groups.map((g) => g.label)).toEqual(['TimeSpecResolver']);
    expect(fn.groups.map((g) => g.label)).toEqual(['RoleService']);
  });
});

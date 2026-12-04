/**
 * ★★★ Provider 索引 —— 「FastAPI 的依赖提供者返回什么类型」。
 *
 * ══════════════════════════════════════════════════════════════
 * ★★★ 为什么需要它
 * ══════════════════════════════════════════════════════════════
 *
 * FastAPI 的 `Depends` 只说明「**谁提供**这个依赖」，不说明「**这个依赖是什么层**」。
 *
 *   Depends(get_redis_dep)         → get_redis_dep 返回 aioredis.Redis → 基础层·缓存
 *   Depends(get_ref_query_service)  → 返回 RefQueryService          → 功能层
 *
 * 两者都是 Depends，层完全不同 —— 所以判定必须**顺着 provider 往下追**。
 *
 * ★ 真实项目的做法（quantor 就是这样）：
 *
 *   common/dependencies.py
 *     async def get_redis_dep() -> aioredis.Redis:      ← 返回类型 = 外部类型
 *   context/materialize/api/dependencies.py
 *     def get_ref_query_service() -> RefQueryService:   ← 返回类型 = 项目内类型
 *
 * ★★★ **返回类型注解**是语法级事实 —— 它直接给出答案，不需要猜。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么这个索引要独立成模块
 * ══════════════════════════════════════════════════════════════
 *
 * 因为它是**跨文件**的：
 *   router.py 里的 `Depends(get_redis_dep)`  →  `dependencies.py` 里的定义
 *
 * 单文件扫描器看不到这个关系 → 必须等全工程扫完后再做一轮解析。
 * 这就是本模块存在的意义：**扫描后的第二遍解析**。
 */

import type { CodeUnit, ProviderInfo } from '../ir/index.js';
import { classifyResourceType } from './resources.js';

/**
 * ★ Provider 函数索引 —— 函数名 → 提供的信息。
 *
 * ★ 索引项比 IR 的 `ProviderInfo` 多一个 `unitId` ——
 *   因为索引是**跨文件**的，需要知道它属于哪个单元。
 */
export interface IndexedProvider extends ProviderInfo {
  /** 所在单元 id */
  unitId: string;
}

/**
 * ★★★ 扫描一个文件，抽出它提供的所有依赖。
 *
 * @param source 文件源码
 * @param unitId 这个文件所属的单元 id
 */
export function extractProviders(source: string, unitId: string): IndexedProvider[] {
  const out: IndexedProvider[] = [];

  // ★ provider 的两种典型形态：
  //   def get_x() -> XxxService:      ← 有返回类型注解
  //   def get_x(): return XxxService() ← 靠 return 语句
  //
  // ★ 只认「看起来像 provider」的函数 —— `get_` / `provide_` / `_dep` / `_factory`
  //   否则整个工程的每个函数都会被当成 provider。
  const fnRe = /def\s+(\w+)\s*\(([^)]*)\)\s*(?:->\s*([\w.\[\], |]+?)\s*)?:/g;
  let m: RegExpExecArray | null;
  while ((m = fnRe.exec(source))) {
    const name = m[1]!;
    const returnType = m[3]?.trim();

    // ── 判断它是不是 provider ──
    const looksProvider =
      /^(get|provide|create|build|make)_/.test(name) ||
      /_(dep|dependency|provider|factory)$/.test(name) ||
      /^(session|db|redis|cache)_/.test(name);
    if (!looksProvider) continue;

    const info: IndexedProvider = { name, unitId };
    if (returnType) {
      info.returnType = simpleTypeName(returnType);
      const kind = classifyResourceType(info.returnType);
      if (kind) {
        info.resourceKind = kind;
      } else {
        // ★ 返回的是「项目内类型」→ 需要顺着这个类继续追
        info.returnsProjectType = true;
      }
    }
    out.push(info);
  }

  // ★ provider 也可能靠 `return Xxx()` 表达类型（没有注解）
  for (const m2 of source.matchAll(
    /def\s+(\w+)\s*\([^)]*\)\s*:\s*\n?[ \t]*(?:return\s+(?:await\s+)?([\w.]+)\s*\()/g,
  )) {
    const name = m2[1]!;
    const ctor = simpleTypeName(m2[2] ?? '');
    if (!ctor) continue;
    if (out.some((p) => p.name === name && p.returnType)) continue;
    const existing = out.find((p) => p.name === name);
    if (existing) {
      existing.returnType = ctor;
      const kind = classifyResourceType(ctor);
      if (kind) {
        existing.resourceKind = kind;
        existing.returnsProjectType = false;
      } else {
        existing.returnsProjectType = true;
      }
    } else {
      const kind = classifyResourceType(ctor);
      out.push({
        name,
        unitId,
        returnType: ctor,
        resourceKind: kind,
        returnsProjectType: !kind,
      });
    }
  }

  return out;
}

/**
 * ★★★ 建立 provider 索引。
 */
export function buildProviderIndex(units: CodeUnit[]): Map<string, IndexedProvider> {
  const index = new Map<string, IndexedProvider>();
  for (const unit of units) {
    for (const p of unit.providers ?? []) {
      // ★ 同名 provider：先到先得（Python 的 import 顺序决定实际生效的那个）
      if (!index.has(p.name)) index.set(p.name, { ...p, unitId: unit.id });
    }
  }
  return index;
}

/**
 * ★★★ 解析 `Depends` 链 —— 把 provider 的返回类型**回填**到引用边上。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 为什么需要这一步
 * ══════════════════════════════════════════════════════════════
 *
 * 单文件扫描时，`Depends(get_redis_dep)` 只能记下「我依赖了 get_redis_dep」，
 * 但**不知道 get_redis_dep 返回什么** —— 那在另一个文件里。
 *
 * ★ 解析后，引用边就能带上类型信息：
 *
 *   Depends(get_redis_dep)  →  get_redis_dep() -> aioredis.Redis  →  基础层·缓存
 *
 * ★ 这条信息让链路图能画出「入口 → 缓存」这条边，
 *   而不是只画到中间的 provider 文件。
 */
export function resolveDependsChains(
  units: CodeUnit[],
  index: Map<string, IndexedProvider>,
): number {
  let resolved = 0;

  for (const unit of units) {
    const refs = unit.refs;
    if (!refs?.length) continue;

    let changed = false;
    for (const ref of refs) {
      if (ref.note !== 'Depends注入') continue;
      const provider = index.get(ref.target);
      if (!provider?.returnType) continue;
      // ★ 已经在目标里记过类型 → 不重复
      if (ref.target === provider.returnType) continue;

      // ★ 把「provider 的返回类型」也作为一条依赖记下来 ——
      //   这样链路能从 provider 继续走到真正的业务/资源单元。
      const already = refs.some((r) => r.target === provider.returnType);
      if (!already) {
        refs.push({
          target: provider.returnType,
          kind: 'code',
          note: '依赖提供',
          confidence: 0.85,
        });
        changed = true;
        resolved++;
      }
    }
    if (changed) {
      // ★ provider 自身没有单位（是函数不是文件）→ 链路上用返回类型代表
      const resolvedCount = refs.filter((r) => r.note === '依赖提供').length;
      unit.note = unit.note
        ? `${unit.note} · Depends 链已解析 ${resolvedCount} 条`
        : `Depends 链已解析 ${resolvedCount} 条`;
    }
  }

  return resolved;
}

/**
 * ★★★ 用 provider 索引**修正**单元的角色。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 修正逻辑
 * ══════════════════════════════════════════════════════════════
 *
 *   1. provider 返回**外部资源类型** → 这个 provider 单元是**基础层**
 *      （`get_redis_dep` → `aioredis.Redis` → 基础层·缓存）
 *
 *   2. provider 返回**项目内类型** → 保持原判（通常是功能层）
 *
 * ★ 只修正「当前判不出」或「只靠名字猜出来」的单元 ——
 *   已经靠注解/资源命令硬判出来的，不动。
 */
export function refineByProviders(units: CodeUnit[]): number {
  let changed = 0;

  for (const unit of units) {
    const own = unit.providers ?? [];
    if (!own.length) continue;

    // ★ 这个单元提供的依赖里，有没有返回外部资源类型的？
    const external = own.find((p) => p.resourceKind);
    if (!external) continue;

    // ★ 已经明确是入口 / 数据结构 → 不动
    if (unit.role.layer === 'entry') continue;
    if (unit.role.category === 'data') continue;

    // ★ 已经是基础层且细分一致 → 不动
    if (unit.role.layer === 'foundation' && unit.role.foundationKind === external.resourceKind) {
      continue;
    }

    // ★ 已经是基础层但细分不同 → 也不动（可能更准确）
    if (unit.role.layer === 'foundation') continue;

    unit.role = {
      category: 'support',
      layer: 'foundation',
      foundationKind: external.resourceKind,
    };
    unit.resourceUse = {
      ...(unit.resourceUse ?? {}),
      held: external.resourceKind,
      evidence: [
        ...(unit.resourceUse?.evidence ?? []),
        `provider ${external.name}() → ${external.returnType}（${external.resourceKind}）`,
      ],
    };
    changed++;
  }

  return changed;
}

/** 取类型名的最后一段（去掉泛型 / 联合类型 / 模块前缀）。 */
function simpleTypeName(type: string): string {
  return (
    type
      .split(/[|\s]/)[0]
      ?.split(/[.\[]/)
      .filter(Boolean)
      .pop() ?? ''
  );
}

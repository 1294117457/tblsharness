import { describe, expect, it } from 'vitest';
import { javaAdapter } from '../src/kernel/scan/java.js';
import { pythonAdapter } from '../src/kernel/scan/python.js';
import { vueAdapter } from '../src/kernel/scan/vue.js';
import { applyRoleRefinement } from '../src/kernel/taxonomy/roles.js';
import type { CodeUnit } from '../src/kernel/ir/index.js';
import type { Link } from '../src/kernel/ir/link.js';
import type { ScanContext } from '../src/kernel/scan/adapter.js';

/**
 * ══════════════════════════════════════════════════════════════
 * ★★★ v17：**数据体纯净性** 回归测试
 * ══════════════════════════════════════════════════════════════
 *
 * ★ 用户原话：
 *   「数据体中，我看到很多的 service 和 mapper 以及 convert，
 *     这是当前静态基础分类和框架加强规则难以覆盖吗，还是哪里错了」
 *   「我想至少 service、mapper 基于 spring 注解应该不会有这种问题吧」
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 三条不变量
 * ══════════════════════════════════════════════════════════════
 *
 *   ① **Service / Mapper / Converter 永远不能是数据体**
 *      —— 无论它们被谁引用（哪怕被基础层引用）。
 *
 *   ② **规则 3「被基础层调用 → 数据体」只对真正的数据载体生效**
 *      —— 这是白名单闸门，不是黑名单。
 *
 *   ③ **扫描期的事实判定不能被图结构改写**
 *      —— 纯类型模块（前端 types.ts）就是数据体；
 *        但 Vue SFC 不是；Python 里「提到 __tablename__」也不是。
 */

const ctx: ScanContext = {
  projectId: 'p',
  root: '/root',
  file: 'x',
  modulePaths: [],
};

/** 扫一个 Java 文件。 */
function scanJava(file: string, source: string): CodeUnit {
  const units = javaAdapter.scan(file, source, { ...ctx, file });
  expect(units.length).toBeGreaterThan(0);
  return units[0]!;
}

/** 扫一个 Python 文件。 */
function scanPython(file: string, source: string): CodeUnit {
  const units = pythonAdapter.scan(file, source, { ...ctx, file });
  expect(units.length).toBe(1);
  return units[0]!;
}

/** 扫一个 Vue 文件（.vue 或 .ts）。 */
function scanVue(file: string, source: string): CodeUnit {
  const units = vueAdapter.scan(file, source, { ...ctx, file });
  expect(units.length).toBe(1);
  return units[0]!;
}

// ══════════════════════════════════════════════════════════
// ① Service / Mapper / Converter 永远不能是数据体
// ══════════════════════════════════════════════════════════

describe('① Service / Mapper / Converter 永远不是数据体', () => {
  const SERVICE = [
    'package com.x.pool.service;',
    '',
    'import org.springframework.stereotype.Service;',
    '',
    '@Service',
    'public class PoolService {',
    '  public java.util.List<String> list() { return null; }',
    '}',
    '',
  ].join('\n');

  const MAPPER = [
    'package com.x.pool.mapper;',
    '',
    'import org.apache.ibatis.annotations.Mapper;',
    '',
    '@Mapper',
    'public interface PoolMapper {',
    '  java.util.List<String> selectAll();',
    '}',
    '',
  ].join('\n');

  const CONVERTER = [
    'package com.x.pool.converter;',
    '',
    'public class PoolConverter {',
    '  public String toVO(Object po) { return null; }',
    '}',
    '',
  ].join('\n');

  it('★ Service 被**基础层**引用 —— 也不能变成数据体', () => {
    const service = scanJava('src/com/x/pool/service/PoolService.java', SERVICE);
    // ★ 先让它进「待定」状态，才能被图规则改写
    service.role = { category: 'support', supportKind: 'unknown', roleSource: 'guess' };

    const mapper = scanJava('src/com/x/pool/mapper/PoolMapper.java', MAPPER);
    const links: Link[] = [
      { from: mapper.id, to: service.id, kind: 'code', via: 'x', confidence: 0.9, note: '调用' },
    ];
    applyRoleRefinement([service, mapper], links);

    // ★ ★ 关键断言：不是数据体
    expect(service.role.category).not.toBe('data');
  });

  it('★ Converter 被 Mapper 引用 —— 不能变成数据体', () => {
    const converter = scanJava('src/com/x/pool/converter/PoolConverter.java', CONVERTER);
    converter.role = { category: 'support', supportKind: 'unknown', roleSource: 'guess' };

    const mapper = scanJava('src/com/x/pool/mapper/PoolMapper.java', MAPPER);
    const links: Link[] = [
      { from: mapper.id, to: converter.id, kind: 'code', via: 'x', confidence: 0.9, note: '调用' },
    ];
    applyRoleRefinement([converter, mapper], links);

    expect(converter.role.category).not.toBe('data');
  });

  it('★ Mapper 自己是基础层·存储 —— 不是数据体', () => {
    const mapper = scanJava('src/com/x/pool/mapper/PoolMapper.java', MAPPER);
    const service = scanJava('src/com/x/pool/service/PoolService.java', SERVICE);
    const links: Link[] = [
      { from: service.id, to: mapper.id, kind: 'code', via: 'x', confidence: 0.9, note: '字段注入' },
    ];
    applyRoleRefinement([mapper, service], links);

    expect(mapper.role.category).not.toBe('data');
    expect(mapper.role.layer).toBe('foundation');
    expect(mapper.role.foundationKind).toBe('storage');
  });
});

// ══════════════════════════════════════════════════════════
// ② 规则 3 的白名单闸门
// ══════════════════════════════════════════════════════════

describe('② 规则 3「被基础层调用 → 数据体」只对数据载体生效', () => {
  /** 一个基础层单元（Mapper）。 */
  const mapper = (): CodeUnit =>
    scanJava(
      'src/com/x/pool/mapper/PoolMapper.java',
      [
        'package com.x.pool.mapper;',
        '',
        'import org.apache.ibatis.annotations.Mapper;',
        '',
        '@Mapper',
        'public interface PoolMapper {',
        '  java.util.List<String> selectAll();',
        '}',
        '',
      ].join('\n'),
    );

  it('★ 真正的数据载体（PO）被基础层引用 —— 仍判成数据体', () => {
    const po = scanJava(
      'src/com/x/pool/entity/StockPoolPO.java',
      [
        'package com.x.pool.entity;',
        '',
        'import com.baomidou.mybatisplus.annotation.TableName;',
        '',
        '@TableName("stock_pool")',
        'public class StockPoolPO {',
        '  private Long id;',
        '  private String name;',
        '}',
        '',
      ].join('\n'),
    );
    expect(po.role.category).toBe('data');

    const m = mapper();
    const links: Link[] = [
      { from: m.id, to: po.id, kind: 'code', via: 'x', confidence: 0.9, note: '泛型实参' },
    ];
    applyRoleRefinement([po, m], links);
    expect(po.role.category).toBe('data');
  });

  it('★ 非数据载体被基础层引用 —— 不能被降级成数据体', () => {
    // ★ 一个「看起来像数据」的类，但 kind 不是数据种类
    const runtime = scanJava(
      'src/com/x/pool/runtime/PoolRuntime.java',
      [
        'package com.x.pool.runtime;',
        '',
        'public class PoolRuntime {',
        '  public String resolve(Long id) { return null; }',
        '}',
        '',
      ].join('\n'),
    );
    runtime.role = { category: 'support', supportKind: 'unknown', roleSource: 'guess' };

    const m = mapper();
    const links: Link[] = [
      { from: m.id, to: runtime.id, kind: 'code', via: 'x', confidence: 0.9, note: '调用' },
    ];
    applyRoleRefinement([runtime, m], links);

    expect(runtime.role.category).not.toBe('data');
  });
});

// ══════════════════════════════════════════════════════════
// ③ 扫描期的事实判定
// ══════════════════════════════════════════════════════════

describe('③ 扫描期的事实判定不能被误伤', () => {
  it('★ Vue SFC（只有 interface + 编译宏）—— 是组件，不是数据体', () => {
    // ★ 实证（用户工程 ScheduleToolbar.vue）：
    //   <script setup lang="ts">
    //     export interface ScheduleFilters { ... }
    //     const filters = defineModel<ScheduleFilters>('filters', ...)
    //     defineProps<{ ... }>()
    //     defineEmits<{ ... }>()
    //   </script>
    const unit = scanVue(
      'src/features/schedule/components/ScheduleToolbar.vue',
      [
        '<script setup lang="ts">',
        "export interface ScheduleFilters { q: string }",
        "const filters = defineModel<ScheduleFilters>('filters', { required: true })",
        'defineProps<{ showAdvanced: boolean }>()',
        "defineEmits<{ 'search-input': [] }>()",
        '</script>',
        '',
      ].join('\n'),
    );
    // ★ ★ 关键断言：不是数据体
    expect(unit.role.category).not.toBe('data');
    expect(unit.role.layer).toBe('function');
  });

  it('★ Vue 页面（DashboardView.vue）—— 是功能层，不是数据体', () => {
    const unit = scanVue(
      'src/features/dashboard/DashboardView.vue',
      [
        '<script setup lang="ts">',
        "import { ref } from 'vue'",
        'interface StatCard { label: string }',
        'const stats = ref<StatCard[]>([])',
        '</script>',
        '',
      ].join('\n'),
    );
    expect(unit.role.category).not.toBe('data');
    expect(unit.role.layer).toBe('function');
  });

  it('★ 纯类型模块（types.ts）—— 仍然判成数据体', () => {
    const unit = scanVue(
      'src/shared/types/pool.ts',
      [
        'export type PoolType = "watchlist" | "industry"',
        '',
        'export interface PoolMember {',
        '  symbol: string',
        '  name?: string | null',
        '}',
        '',
      ].join('\n'),
    );
    expect(unit.role.category).toBe('data');
  });

  it('★ Python：只在**注释里**提到 __tablename__ —— 不是数据体', () => {
    // ★ 实证（用户工程 collector/src/common/health_spec.py）：
    //   注释里写「`model.__tablename__` 应该与 collect/model/*.py 保持一致」
    const unit = scanPython(
      'src/common/health_spec.py',
      [
        '"""健康检查规格',
        '',
        '- model.__tablename__ 应该与 collect/model/*.py 保持一致',
        '"""',
        '',
        'def check_health(spec):',
        '    return {"ok": True}',
        '',
      ].join('\n'),
    );
    expect(unit.role.category).not.toBe('data');
  });

  it('★ Python：**读取**别人的 __tablename__ —— 不是数据体', () => {
    // ★ 实证（用户工程 quantor/tools/check_sources.py）：
    //   `tname = model.__tablename__` 只是读别人的表名
    const unit = scanPython(
      'tools/check_sources.py',
      [
        'def check(model):',
        '    tname = model.__tablename__',
        '    return tname',
        '',
      ].join('\n'),
    );
    expect(unit.role.category).not.toBe('data');
  });

  it('★ Python：**声明** __tablename__ —— 仍然是数据体', () => {
    const unit = scanPython(
      'src/models/stock.py',
      [
        'from sqlalchemy.orm import DeclarativeBase',
        '',
        'class Base(DeclarativeBase):',
        '    pass',
        '',
        'class StockPO(Base):',
        '    __tablename__ = "stock"',
        '    id: int',
        '',
      ].join('\n'),
    );
    expect(unit.role.category).toBe('data');
  });
});

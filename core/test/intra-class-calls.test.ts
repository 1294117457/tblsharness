import { describe, expect, it } from 'vitest';
import { javaAdapter } from '../src/kernel/scan/java.js';
import { buildMethodEdges } from '../src/kernel/taxonomy/methodEdges.js';

/**
 * ★★★ v14：**同类裸调用** —— `memberCounts(rows)`。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 问题
 * ══════════════════════════════════════════════════════════════
 *
 *   Java 里同类的私有辅助方法**不需要接收者**：
 *
 *     public List<PoolVO> list(PoolQuery q) {
 *       List<StockPoolPO> rows = stockPoolMapper.selectPage(q);
 *       Map<Long, Integer> counts = memberCounts(rows);   // ★ 裸调用
 *       ...
 *     }
 *
 *     private Map<Long, Integer> memberCounts(List<StockPoolPO> rows) { ... }
 *
 *   ★ 老逻辑只记**带接收者**的调用（`x.y()`）——
 *     这条边整个丢了，方法级链子在「Service 内部」就断了，
 *     `PoolMemberMapper.selectMemberCounts` 完全看不见。
 *
 * ══════════════════════════════════════════════════════════════
 * ★ 解法的安全边界
 * ══════════════════════════════════════════════════════════════
 *
 *   只有当调用名**恰好**是本类已声明的方法名时，才标成「同类调用」。
 *
 *   这样：
 *     `memberCounts(rows)`  → 本类有 `memberCounts` → ✅ 同类调用
 *     `validate(x)`         → 本类没有 `validate`   → ❌ 不是同类调用
 */

/** 一个带私有辅助方法的 Service。 */
const SERVICE = [
  'package com.x.pool;',
  '',
  'import com.x.pool.mapper.StockPoolMapper;',
  'import com.x.pool.mapper.PoolMemberMapper;',
  '',
  '@Service',
  'public class PoolServiceImpl {',
  '',
  '  private final StockPoolMapper stockPoolMapper;',
  '  private final PoolMemberMapper poolMemberMapper;',
  '',
  '  public List<PoolVO> list(PoolQuery q) {',
  '    List<StockPoolPO> rows = stockPoolMapper.selectPage(q);',
  '    // ★ 同类裸调用 —— 没有接收者',
  '    Map<Long, Integer> counts = memberCounts(rows);',
  '    return toVO(rows, counts);',
  '  }',
  '',
  '  private Map<Long, Integer> memberCounts(List<StockPoolPO> rows) {',
  '    return poolMemberMapper.selectMemberCounts(rows);',
  '  }',
  '',
  '  private List<PoolVO> toVO(List<StockPoolPO> rows, Map<Long, Integer> counts) {',
  '    // ★ 对外部静态工具的裸调用 —— 本类没有这个方法，不该被当同类调用',
  '    return Validate.check(rows, counts);',
  '  }',
  '',
  '}',
  '',
].join('\n');

/** 被调用的 Mapper —— 方法级边要有目标单元才能连上。 */
const MAPPER = [
  'package com.x.pool.mapper;',
  '',
  'public interface PoolMemberMapper {',
  '  List<PoolMembershipRow> selectMemberCounts(List<Long> poolIds);',
  '}',
  '',
].join('\n');

describe('★ v14 Java —— 同类裸调用', () => {
  const units = [
    ...javaAdapter.scan(
      'src/com/x/pool/PoolServiceImpl.java',
      SERVICE,
      {
        projectId: 'backend',
        root: '/x',
        file: 'src/com/x/pool/PoolServiceImpl.java',
        modulePaths: [],
      },
    ),
    ...javaAdapter.scan(
      'src/com/x/pool/mapper/PoolMemberMapper.java',
      MAPPER,
      {
        projectId: 'backend',
        root: '/x',
        file: 'src/com/x/pool/mapper/PoolMemberMapper.java',
        modulePaths: [],
      },
    ),
  ];

  it('★ 扫到了方法', () => {
    const names = units.flatMap((u) => (u.methods ?? []).map((m) => m.name));
    expect(names).toContain('list');
    expect(names).toContain('memberCounts');
  });

  it('★ `memberCounts(rows)` 被记成同类调用', () => {
    const unit = units.find((u) => u.fqn?.endsWith('PoolServiceImpl'))!;
    const list = unit.methods!.find((m) => m.name === 'list')!;
    const selfCall = list.calls?.find((c) => c.target === 'memberCounts');
    expect(selfCall).toBeDefined();
    expect(selfCall!.self).toBe(true);
  });

  it('★ 带接收者的调用 —— 不标 self', () => {
    const unit = units.find((u) => u.fqn?.endsWith('PoolServiceImpl'))!;
    const list = unit.methods!.find((m) => m.name === 'list')!;
    const mapperCall = list.calls?.find((c) => c.target === 'selectPage');
    expect(mapperCall).toBeDefined();
    expect(mapperCall!.self).toBeFalsy();
  });

  it('★ 对外部工具的裸调用 —— **不**标 self', () => {
    const unit = units.find((u) => u.fqn?.endsWith('PoolServiceImpl'))!;
    const toVO = unit.methods!.find((m) => m.name === 'toVO')!;
    const external = toVO.calls?.find((c) => c.target === 'check');
    // ★ 本类没有 `check` 方法 —— 不能误判成同类调用
    expect(external?.self ?? false).toBe(false);
  });

  it('★ 方法声明本身 —— 不能被当成调用', () => {
    const unit = units.find((u) => u.fqn?.endsWith('PoolServiceImpl'))!;
    const memberCounts = unit.methods!.find((m) => m.name === 'memberCounts')!;
    // ★ `memberCounts` 方法体里没有调用自己 —— 声明处不该产出边
    const selfCall = memberCounts.calls?.find((c) => c.target === 'memberCounts');
    expect(selfCall).toBeUndefined();
  });

  it('★★★ 方法级边能走到 Mapper —— 链路不断', () => {
    const { edges } = buildMethodEdges({ units, links: [] });

    const listToMemberCounts = edges.find(
      (e) =>
        e.from.endsWith('#list') &&
        e.to.endsWith('#memberCounts') &&
        e.via === 'resolved',
    );
    expect(listToMemberCounts).toBeDefined();
    expect(listToMemberCounts!.confidence).toBeGreaterThanOrEqual(0.9);

    // ★ 关键：`memberCounts` → `PoolMemberMapper.selectMemberCounts`
    const memberCountsEdge = edges.find(
      (e) => e.from.endsWith('#memberCounts') && e.to.endsWith('#selectMemberCounts'),
    );
    expect(memberCountsEdge).toBeDefined();
  });
});

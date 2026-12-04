import { describe, expect, it } from 'vitest';
import {
  buildUnitDetail,
  compareTableFields,
  isEntityLike,
  matchFieldNames,
  normalizeFieldName,
  typesCompatible,
} from '../src/kernel/views/unitDetail.js';
import { role, type CodeUnit } from '../src/kernel/ir/index.js';
import type { Link } from '../src/kernel/ir/link.js';

/**
 * ★ 单元详情视图测试 —— 字段对照 + 引用解析。
 *
 * ★ 重点覆盖「类型兼容」判定 ——
 *   它最容易出**误报**（把正常字段报成不一致），
 *   误报多了这个面板就没人看了。
 */

describe('normalizeFieldName', () => {
  it('驼峰 ↔ 下划线归一', () => {
    expect(normalizeFieldName('createdAt')).toBe('createdat');
    expect(normalizeFieldName('created_at')).toBe('createdat');
    expect(normalizeFieldName('isArchived')).toBe('isarchived');
    expect(normalizeFieldName('is_archived')).toBe('isarchived');
  });

  it('忽略首尾下划线和大小写', () => {
    expect(normalizeFieldName('_ID_')).toBe('id');
    expect(normalizeFieldName('UserID')).toBe('userid');
  });
});

describe('matchFieldNames', () => {
  it('精确匹配', () => {
    const m = matchFieldNames('id', 'id');
    expect(m.matched).toBe(true);
    expect(m.by).toBe('exact');
    expect(m.confidence).toBe(1);
  });

  it('归一化匹配（驼峰 ↔ 下划线）', () => {
    const m = matchFieldNames('userId', 'user_id');
    expect(m.matched).toBe(true);
    expect(m.by).toBe('normalized');
  });

  it('短名不匹配（避免 id 匹配到 valid）', () => {
    const m = matchFieldNames('id', 'valid');
    expect(m.matched).toBe(false);
  });

  it('完全不匹配', () => {
    expect(matchFieldNames('foo', 'bar').matched).toBe(false);
  });
});

describe('typesCompatible', () => {
  it('数值家族', () => {
    expect(typesCompatible('Integer', 'integer')).toBe(true);
    expect(typesCompatible('Long', 'bigint')).toBe(true);
    expect(typesCompatible('int', 'int4')).toBe(true);
  });

  it('字符串家族（带长度参数）', () => {
    expect(typesCompatible('String', 'varchar(64)')).toBe(true);
    expect(typesCompatible('String', 'text')).toBe(true);
  });

  it('时间家族（带时区修饰）', () => {
    expect(typesCompatible('OffsetDateTime', 'timestamp with time zone')).toBe(true);
    expect(typesCompatible('LocalDateTime', 'timestamp')).toBe(true);
    expect(typesCompatible('LocalDateTime', 'timestamp without time zone')).toBe(true);
  });

  it('数值 ↔ 字符串 不兼容', () => {
    expect(typesCompatible('Integer', 'varchar(32)')).toBe(false);
    expect(typesCompatible('Long', 'text')).toBe(false);
  });

  it('枚举 ↔ varchar 视为兼容（常见且正常）', () => {
    expect(typesCompatible('AgentRole', 'varchar(32)')).toBe(true);
  });

  it('布尔 / JSON', () => {
    expect(typesCompatible('Boolean', 'boolean')).toBe(true);
    expect(typesCompatible('Map<String,Object>', 'jsonb')).toBe(true);
  });
});

describe('compareTableFields', () => {
  const code = [
    { name: 'id', type: 'String' },
    { name: 'userId', type: 'Integer' },
    { name: 'createdAt', type: 'OffsetDateTime' },
    { name: 'role', type: 'AgentRole' },
    { name: 'legacyFlag', type: 'Boolean' },
  ];
  const db = [
    { name: 'id', type: 'varchar(64)', nullable: false, primaryKey: true },
    { name: 'user_id', type: 'integer', nullable: false },
    { name: 'created_at', type: 'timestamp with time zone', nullable: false },
    { name: 'role', type: 'varchar(32)', nullable: true },
    { name: 'is_deleted', type: 'boolean', nullable: false },
  ];

  it('驼峰 ↔ 下划线全部配上', () => {
    const cmp = compareTableFields('t', undefined, code, db);
    expect(cmp.matched.length).toBe(4);
    expect(cmp.codeOnly.map((f) => f.name)).toEqual(['legacyFlag']);
    expect(cmp.dbOnly.map((f) => f.name)).toEqual(['is_deleted']);
  });

  it('类型都兼容（无误报）', () => {
    const cmp = compareTableFields('t', undefined, code, db);
    expect(cmp.typeMismatch.length).toBe(0);
  });

  it('主键 / 必填标记带过来', () => {
    const cmp = compareTableFields('t', undefined, code, db);
    const id = cmp.matched.find((m) => m.name === 'id');
    expect(id?.matched).toBe('id');
    // db 侧 nullable=false → 必填
    const dbId = cmp.matched.find((m) => m.matched === 'id');
    expect(dbId?.required).toBe(true);
  });

  it('类型真的对不上时会被抓出来', () => {
    const cmp = compareTableFields('t', undefined, [{ name: 'cnt', type: 'Integer' }], [
      { name: 'cnt', type: 'varchar(10)' },
    ]);
    expect(cmp.typeMismatch.length).toBe(1);
    expect(cmp.typeMismatch[0]!.code.name).toBe('cnt');
    expect(cmp.typeMismatch[0]!.db.type).toBe('varchar(10)');
  });
});

describe('buildUnitDetail', () => {
  const units: CodeUnit[] = [
    {
      id: 'p:java:com.x.PoolController',
      projectId: 'p',
      stack: 'java',
      role: role('entry'),
      fqn: 'com.x.PoolController',
      file: 'src/PoolController.java',
      kind: 'controller',
      belong: 'primary',
      methods: [
        {
          name: 'list',
          params: [{ name: 'q', type: 'PoolQueryDTO' }],
          returns: 'Page<PoolVO>',
          calls: [{ target: 'queryPools', owner: 'poolService', receiver: 'PoolService' }],
        },
      ],
      refs: [{ target: 'com.x.PoolService', kind: 'code', note: '字段注入' }],
    },
    {
      id: 'p:java:com.x.PoolPO',
      projectId: 'p',
      stack: 'java',
      role: role('data'),
      fqn: 'com.x.PoolPO',
      file: 'src/PoolPO.java',
      kind: 'po',
      belong: 'primary',
      fields: [{ name: 'id', type: 'String' }],
      tables: [{ key: 'pools', belong: 'primary', via: 'orm' }],
    },
  ];

  const links: Link[] = [
    {
      from: 'p:java:com.x.PoolController',
      to: 'p:java:com.x.PoolPO',
      kind: 'code',
      via: 'com.x.PoolPO',
      confidence: 0.8,
    },
  ];

  const tables = [
    {
      key: 'pools',
      schema: 'public',
      columns: [{ name: 'id', type: 'varchar(64)', nullable: false, primaryKey: true }],
    },
  ];

  it('找不到单元返回 null', () => {
    expect(buildUnitDetail('nope', { units, links, tables })).toBeNull();
  });

  it('上下游正确', () => {
    const d = buildUnitDetail('p:java:com.x.PoolController', { units, links, tables })!;
    expect(d.upstream.length).toBe(0);
    expect(d.downstream.length).toBe(1);
    expect(d.downstream[0]!.to).toBe('p:java:com.x.PoolPO');
  });

  it('方法 + 调用边带出来', () => {
    const d = buildUnitDetail('p:java:com.x.PoolController', { units, links, tables })!;
    expect(d.unit.methods?.[0]?.calls?.[0]?.target).toBe('queryPools');
    expect(d.unit.methods?.[0]?.calls?.[0]?.receiver).toBe('PoolService');
  });

  it('实体类才做字段对照', () => {
    const ctrl = buildUnitDetail('p:java:com.x.PoolController', { units, links, tables })!;
    expect(ctrl.comparisons.length).toBe(0);

    const po = buildUnitDetail('p:java:com.x.PoolPO', { units, links, tables })!;
    expect(po.comparisons.length).toBe(1);
    expect(po.comparisons[0]!.matched.length).toBe(1);
  });

  it('refs 解析成可读单元', () => {
    const d = buildUnitDetail('p:java:com.x.PoolController', { units, links, tables })!;
    expect(d.refs.length).toBe(1);
    // com.x.PoolService 不在 units 里 → 解析不到，保留原值
    expect(d.refs[0]!.target).toBe('com.x.PoolService');
    expect(d.refs[0]!.resolved).toBeUndefined();
  });
});

describe('isEntityLike', () => {
  it('role=entity 或 kind=po 都算', () => {
    expect(isEntityLike({ role: role('data'), kind: 'po' } as CodeUnit)).toBe(true);
    expect(isEntityLike({ role: role('function'), kind: 'po' } as CodeUnit)).toBe(true);
    expect(isEntityLike({ role: role('function'), kind: 'service' } as CodeUnit)).toBe(false);
  });
});

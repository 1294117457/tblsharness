import { describe, expect, it } from 'vitest';
import { normalizeTables, parseTblsJson } from '../src/kernel/connection/tbls.js';
import type { WorkspaceDatabase } from '../src/kernel/ir/index.js';

/**
 * ★ tbls 快照归一化测试。
 *
 *   背景：tbls 导出的 JSON 里，表名带 schema 前缀（`public.stock_pools`），
 *   而代码扫描出来的表名是短名（`stock_pools`）——
 *   两者对不上，表结构就关联不上，列信息全都看不到。
 */
const db: WorkspaceDatabase = {
  id: 'attribution',
  driver: 'postgres',
  defaultSchema: 'public',
};

describe('parseTblsJson', () => {
  it('rejects non-JSON output', () => {
    expect(() => parseTblsJson('not json')).toThrow(/JSON/);
  });

  it('rejects JSON without a tables array', () => {
    expect(() => parseTblsJson('{"name":"x"}')).toThrow(/tables/);
  });

  it('accepts a valid tbls export', () => {
    const schema = parseTblsJson('{"name":"db","tables":[]}');
    expect(schema.tables).toEqual([]);
  });
});

describe('normalizeTables', () => {
  it('strips the schema prefix so table names match the code scanner', () => {
    const tables = normalizeTables(
      {
        tables: [
          {
            name: 'public.stock_pools',
            columns: [{ name: 'id', type: 'integer' }],
          },
        ],
      },
      db,
    );
    expect(tables).toHaveLength(1);
    expect(tables[0]!.key).toBe('stock_pools');
    expect(tables[0]!.schema).toBe('public');
    expect(tables[0]!.db).toBe('attribution');
  });

  it('keeps the full name when there is no default schema', () => {
    const tables = normalizeTables(
      { tables: [{ name: 'public.stock_pools' }] },
      { id: 'x', driver: 'postgres' },
    );
    expect(tables[0]!.key).toBe('public.stock_pools');
  });

  it('drops tables without a name', () => {
    const tables = normalizeTables({ tables: [{ name: '' }, { name: 'ok' }] }, db);
    expect(tables.map((t) => t.key)).toEqual(['ok']);
  });

  it('maps column attributes', () => {
    const tables = normalizeTables(
      {
        tables: [
          {
            name: 'public.t',
            columns: [
              { name: 'id', type: 'integer', nullable: false, primary: true },
              { name: 'email', type: 'varchar(64)', unique: true },
              { name: 'note', type: 'text' },
            ],
          },
        ],
      },
      db,
    );
    const cols = tables[0]!.columns;
    expect(cols).toHaveLength(3);
    expect(cols[0]).toMatchObject({ name: 'id', type: 'integer', nullable: false, primaryKey: true });
    expect(cols[1]).toMatchObject({ name: 'email', unique: true });
    // 缺省时 nullable = true
    expect(cols[2]!.nullable).toBe(true);
    expect(cols[2]!.primaryKey).toBe(false);
  });

  it('maps foreign key relations', () => {
    const tables = normalizeTables(
      {
        tables: [
          {
            name: 'public.child',
            relations: [
              { columns: ['parent_id'], parent_table: 'public.parent', parent_columns: ['id'] },
            ],
          },
        ],
      },
      db,
    );
    expect(tables[0]!.relations).toEqual([
      { from: ['parent_id'], to: ['id'], toTable: 'public.parent' },
    ]);
  });

  it('handles an empty tbls export', () => {
    expect(normalizeTables({ tables: [] }, db)).toEqual([]);
    expect(normalizeTables(undefined, db)).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';
import { Harness } from '../src/kernel/harness.js';
import { CONNECTION_DRIVERS } from '../src/kernel/connection/profile.js';

/**
 * ★ 契约测试 —— 锁死「内核返回形状 ↔ 前端期望形状」。
 *
 *   背景：曾经内核 drivers() 返回 { drivers, dsnExamples }，
 *   而前端当扁平数组用 → drivers.map 炸掉 → React 整棵树卸载 → 白屏。
 *   这类问题必须在 CI 里拦住，而不是等用户点开弹窗才发现。
 */
describe('HTTP 契约：/api/drivers', () => {
  const harness = new Harness(process.cwd());

  it('返回 { drivers, dsnExamples } 而不是裸数组', () => {
    const r = harness.drivers();
    expect(Array.isArray(r)).toBe(false);
    expect(Array.isArray(r.drivers)).toBe(true);
    expect(Array.isArray(r.dsnExamples)).toBe(true);
  });

  it('每个驱动都带前端渲染表单所需的字段', () => {
    for (const d of harness.drivers().drivers) {
      expect(typeof d.id).toBe('string');
      expect(typeof d.label).toBe('string');
      expect(Array.isArray(d.fields)).toBe(true);
      // ★ security 一旦存在，options 必须是数组 —— 前端要 .map 它
      if (d.security) {
        expect(Array.isArray(d.security.options)).toBe(true);
        for (const o of d.security.options) {
          expect(typeof o.value).toBe('string');
          expect(typeof o.label).toBe('string');
        }
        expect(typeof d.security.local).toBe('string');
        expect(typeof d.security.remote).toBe('string');
      }
    }
  });

  it('驱动 id 与 CONNECTION_DRIVERS 一致', () => {
    expect(harness.drivers().drivers.map((d) => d.id)).toEqual(
      CONNECTION_DRIVERS.map((d) => d.id),
    );
  });

  it('sqlite 只要求 file 字段、postgres 要求服务器字段', () => {
    const sqlite = harness.drivers().drivers.find((d) => d.id === 'sqlite');
    expect(sqlite?.fields).toEqual(['file']);
    const pg = harness.drivers().drivers.find((d) => d.id === 'postgres');
    expect(pg?.fields).toContain('host');
    expect(pg?.fields).toContain('port');
    expect(pg?.fields).toContain('database');
  });
});

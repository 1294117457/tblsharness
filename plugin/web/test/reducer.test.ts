import { describe, expect, it } from 'vitest';
import { asArray, initialState, reducer } from '../src/state/reducer';

describe('asArray —— 防御性取值', () => {
  it('数组原样返回', () => {
    expect(asArray<number>([1, 2, 3])).toEqual([1, 2, 3]);
  });

  it('对象形态 { drivers: [...] } 也能取出数组', () => {
    expect(asArray<string>({ drivers: ['a', 'b'] })).toEqual(['a', 'b']);
    expect(asArray<string>({ items: ['x'] })).toEqual(['x']);
    expect(asArray<string>({ data: ['y'] })).toEqual(['y']);
  });

  it('无法识别时返回空数组，绝不返回 undefined', () => {
    // ★ 这是关键：返回 undefined 会让 .map 直接炸掉 → 白屏
    expect(asArray(undefined)).toEqual([]);
    expect(asArray(null)).toEqual([]);
    expect(asArray('str')).toEqual([]);
    expect(asArray(42)).toEqual([]);
    expect(asArray({ nope: 1 })).toEqual([]);
  });
});

describe('reducer —— 形状不匹配也不崩', () => {
  it('drivers 收到对象也能安全归一', () => {
    const state = reducer(initialState, {
      type: 'drivers',
      items: { drivers: [{ id: 'postgres', label: 'PostgreSQL', fields: [] }] } as never,
    });
    expect(state.drivers).toHaveLength(1);
    expect(state.drivers[0]!.id).toBe('postgres');
  });

  it('drivers 收到垃圾数据归一成空数组', () => {
    const state = reducer(initialState, { type: 'drivers', items: undefined as never });
    expect(state.drivers).toEqual([]);
  });

  it('links / units / modules 同样受保护', () => {
    const s1 = reducer(initialState, { type: 'links', items: null as never });
    expect(s1.links).toEqual([]);
    const s2 = reducer(initialState, { type: 'units', items: undefined as never });
    expect(s2.units).toEqual([]);
    const s3 = reducer(initialState, { type: 'modules', items: 'x' as never });
    expect(s3.modules).toEqual([]);
  });

  it('modal 可切换到 connection 并安全关闭，error 可设置与清空', () => {
    const opened = reducer(initialState, { type: 'modal', modal: { kind: 'connection' } });
    expect(opened.modal).toEqual({ kind: 'connection' });
    const closed = reducer(opened, { type: 'modal', modal: null });
    expect(closed.modal).toBeNull();

    const withErr = reducer(closed, { type: 'error', message: '目录不存在' });
    expect(withErr.error).toBe('目录不存在');
    const cleared = reducer(withErr, { type: 'error', message: null });
    expect(cleared.error).toBeNull();
  });
});

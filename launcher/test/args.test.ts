import { describe, expect, it } from 'vitest';
import { parseCommand, flagValue } from '../src/args.js';

/**
 * ★ 命令行解析测试。
 *
 *   重点覆盖「start 可省略」这条规则 ——
 *   它是 `npm start web` 能用的前提
 *   （npm 转发参数时会吃掉一层 `--`，第一个参数可能直接是客户端名）。
 */

const KNOWN = ['web', 'cursor', 'vscode'];

describe('parseCommand —— 子命令', () => {
  it('start web → 启动 web 客户端', () => {
    const r = parseCommand(['start', 'web'], KNOWN);
    expect(r.command).toBe('start');
    expect(r.client).toBe('web');
  });

  it('★ web（省略 start）→ 等价于 start web', () => {
    const r = parseCommand(['web'], KNOWN);
    expect(r.command).toBe('start');
    expect(r.client).toBe('web');
  });

  it('无参数 → 只起内核', () => {
    const r = parseCommand([], KNOWN);
    expect(r.command).toBe('start');
    expect(r.client).toBeUndefined();
  });

  it('list → 列出客户端', () => {
    expect(parseCommand(['list'], KNOWN).command).toBe('list');
  });

  it('ls 是 list 的别名', () => {
    expect(parseCommand(['ls'], KNOWN).command).toBe('list');
  });

  it('--help / help → 帮助', () => {
    expect(parseCommand(['--help'], KNOWN).command).toBe('help');
    expect(parseCommand(['-h'], KNOWN).command).toBe('help');
    expect(parseCommand(['help'], KNOWN).command).toBe('help');
  });

  it('未知命令 → help（由调用方报错）', () => {
    expect(parseCommand(['乱写的命令'], KNOWN).command).toBe('help');
  });
});

describe('parseCommand —— 客户端与开关', () => {
  it('★ 省略 start 时，后续参数照样解析', () => {
    const r = parseCommand(['web', '--dev'], KNOWN);
    expect(r.client).toBe('web');
    expect(r.dev).toBe(true);
  });

  it('解析 --port', () => {
    expect(parseCommand(['start', 'web', '--port', '4000'], KNOWN).port).toBe(4000);
  });

  it('解析 --root', () => {
    expect(parseCommand(['start', 'web', '--root', 'D:/ws'], KNOWN).root).toBe('D:/ws');
  });

  it('★ flag 的值不会被当成客户端名', () => {
    // ★ 回归：`--root demo-workspace` 里的值曾被当成位置参数，
    //   于是 `codial start --root ./ws` 报「找不到客户端：./ws」。
    const r = parseCommand(['start', '--root', 'demo-workspace'], KNOWN);
    expect(r.client).toBeUndefined();
    expect(r.root).toBe('demo-workspace');
  });

  it('★ flag 在客户端名之前也不串位', () => {
    const r = parseCommand(['start', '--port', '4000', 'web'], KNOWN);
    expect(r.client).toBe('web');
    expect(r.port).toBe(4000);
  });

  it('解析 --host', () => {
    expect(parseCommand(['start', 'web', '--host', '0.0.0.0'], KNOWN).host).toBe('0.0.0.0');
  });

  it('host 默认为 127.0.0.1', () => {
    expect(parseCommand(['start', 'web'], KNOWN).host).toBe('127.0.0.1');
  });

  it('解析多个 --allow-root', () => {
    const r = parseCommand(
      ['start', 'web', '--allow-root', 'D:/a', '--allow-root', 'D:/b'],
      KNOWN,
    );
    expect(r.allowedRoots).toEqual(['D:/a', 'D:/b']);
  });

  it('没有 --allow-root 时是 undefined', () => {
    expect(parseCommand(['start', 'web'], KNOWN).allowedRoots).toBeUndefined();
  });

  it('dev 默认 false', () => {
    expect(parseCommand(['start', 'web'], KNOWN).dev).toBe(false);
  });

  it('未知客户端名不会被误判成 start', () => {
    // ★ 关键：不在已知列表里的第一个参数 → 报「未知命令」，
    //   而不是悄悄当成客户端然后报「找不到客户端」。
    const r = parseCommand(['nope'], KNOWN);
    expect(r.command).toBe('help');
  });
});

describe('flagValue', () => {
  it('取 --flag value', () => {
    expect(flagValue(['--port', '4000'], '--port')).toBe('4000');
  });

  it('flag 不存在 → undefined', () => {
    expect(flagValue(['--port', '4000'], '--root')).toBeUndefined();
  });

  it('flag 在最后（没有值）→ undefined', () => {
    expect(flagValue(['--port'], '--port')).toBeUndefined();
  });

  it('下一个是 --xxx → undefined', () => {
    expect(flagValue(['--port', '--dev'], '--port')).toBeUndefined();
  });
});

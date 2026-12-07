import { describe, expect, it } from 'vitest';
import { CodialClient } from '../src/expose/http/client.js';
import {
  createInstanceId,
  daemonIndexFile,
  readDaemonIndex,
  registerInstance,
  samePath,
  unregisterInstance,
} from '../src/expose/http/daemon.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

/**
 * ★ 服务发现相关测试。
 *
 *   踩过的坑：注册表里存的是 resolve 过的绝对路径（Windows 上 'd:\\x'），
 *   调用方传 'd:/x' —— 字符串不等，发现就miss了，白白降级成进程内。
 */
describe('daemon 注册表', () => {
  it('注册 → 读取 → 注销', async () => {
    const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'codial-daemon-')), 'daemon.json');
    await registerInstance(
      { id: 'i1', pid: 123, port: 38001, host: '127.0.0.1', root: '/w/one' },
      file,
    );
    let idx = await readDaemonIndex(file);
    expect(idx.instances).toHaveLength(1);
    expect(idx.instances[0]!.port).toBe(38001);

    await unregisterInstance('i1', file);
    idx = await readDaemonIndex(file);
    expect(idx.instances).toHaveLength(0);
  });

  it('同端口再注册会覆盖旧记录，不留重复', async () => {
    const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'codial-daemon-')), 'daemon.json');
    await registerInstance(
      { id: 'old', pid: 1, port: 38002, host: '127.0.0.1', root: '/w/old' },
      file,
    );
    await registerInstance(
      { id: 'new', pid: 2, port: 38002, host: '127.0.0.1', root: '/w/new' },
      file,
    );
    const idx = await readDaemonIndex(file);
    expect(idx.instances).toHaveLength(1);
    expect(idx.instances[0]!.id).toBe('new');
    expect(idx.instances[0]!.root).toBe('/w/new');
  });

  it('默认注册表路径在 ~/.codial/daemon.json', () => {
    expect(daemonIndexFile()).toMatch(/daemon\.json$/);
    expect(daemonIndexFile()).toContain('.codial');
  });

  it('实例 id 不重复', () => {
    const ids = new Set(Array.from({ length: 50 }, () => createInstanceId()));
    expect(ids.size).toBe(50);
  });
});

describe('samePath —— 路径归一化比较', () => {
  it('斜杠方向不同也算同一个目录', () => {
    // ★ 这就是服务发现 miss 的原因：注册表存 'd:\x'，调用方传 'd:/x'
    expect(samePath('d:/work/demo', 'd:\\work\\demo')).toBe(true);
  });

  it('尾部斜杠不影响判定', () => {
    expect(samePath('/w/demo/', '/w/demo')).toBe(true);
    expect(samePath('/w/demo', '/w/demo/')).toBe(true);
  });

  it('相对路径按 cwd 展开后比较', () => {
    expect(samePath('.', process.cwd())).toBe(true);
  });

  it('不同目录判为不等', () => {
    expect(samePath('/w/one', '/w/two')).toBe(false);
  });

  it('空值判为不等', () => {
    expect(samePath('', '/w/one')).toBe(false);
    expect(samePath('/w/one', '')).toBe(false);
  });
});

/**
 * ★ 客户端没有「模式」了 —— 只有一种形态：纯 HTTP。
 *
 *   以前有 inline 降级（连不上就用进程内库），
 *   现在去掉了：连不上就抛错，让调用方明确知道「内核没起」。
 *   要进程内能力就用 createCodial，那是另一条明确的路。
 */
describe('CodialClient —— 只有 HTTP 一种形态', () => {
  it('没有 inline 模式', () => {
    // ★ 编译期 + 运行期双重保证：类型里没有 inline，实例上也没有 mode
    expect('inline' in new CodialClient({ url: '' })).toBe(false);
  });

  it('连不上时 ping 返回 false', async () => {
    const c = new CodialClient({ url: 'http://127.0.0.1:1', timeout: 800 });
    expect(await c.ping()).toBe(false);
  });

  it('连不上时业务调用抛错（不静默降级）', async () => {
    const c = new CodialClient({ url: 'http://127.0.0.1:1', timeout: 800 });
    await expect(c.status()).rejects.toThrow();
  });

  it('firstHealthy 找不到可用实例时返回 null', async () => {
    const c = await CodialClient.firstHealthy(['http://127.0.0.1:1'], { timeout: 800 });
    expect(c).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { discoverPlugins, findPlugin, pluginRoot } from '../src/registry.js';

/**
 * ★ 插件契约测试 —— 保证「加一个客户端 = 加一个目录 + 一份声明」，不改内核。
 *
 *   契约的两条硬规则：
 *     ① 每个 plugin 包的 package.json 必须有 harness.client
 *     ② 客户端标识必须全局唯一（launcher 靠它匹配）
 */

const repoRoot = path.resolve(process.cwd(), '..');

describe('插件注册表', () => {
  it('能扫到 plugin 目录', () => {
    expect(pluginRoot(repoRoot)).toContain('plugin');
  });

  it('发现 web 客户端', () => {
    const plugins = discoverPlugins(repoRoot);
    expect(plugins.length).toBeGreaterThan(0);
    expect(plugins.map((p) => p.client)).toContain('web');
  });

  it('★ 每个插件都必须声明 client 标识', () => {
    for (const plugin of discoverPlugins(repoRoot)) {
      expect(plugin.client, `插件 ${plugin.dir} 缺少 harness.client`).toBeTruthy();
      expect(plugin.client.length).toBeGreaterThan(0);
    }
  });

  it('★ 客户端标识全局唯一', () => {
    const clients = discoverPlugins(repoRoot).map((p) => p.client);
    expect(new Set(clients).size).toBe(clients.length);
  });

  it('★ 客户端标识不能含路径分隔符或空格', () => {
    for (const plugin of discoverPlugins(repoRoot)) {
      expect(plugin.client).toMatch(/^[a-z0-9][a-z0-9-]*$/);
    }
  });

  it('★ 每个插件至少有一种启动方式', () => {
    for (const plugin of discoverPlugins(repoRoot)) {
      const hasDev = Boolean(plugin.spec.dev?.command);
      const hasProd = Boolean(plugin.spec.prod?.staticDir);
      expect(hasDev || hasProd, `插件 ${plugin.client} 既没有 dev 也没有 prod`).toBe(true);
    }
  });

  it('dev 声明必须带 command', () => {
    for (const plugin of discoverPlugins(repoRoot)) {
      if (plugin.spec.dev) {
        expect(plugin.spec.dev.command).toBeTruthy();
      }
    }
  });

  it('prod 声明必须带 staticDir', () => {
    for (const plugin of discoverPlugins(repoRoot)) {
      if (plugin.spec.prod) {
        expect(plugin.spec.prod.staticDir).toBeTruthy();
      }
    }
  });

  it('能按 client 标识找到插件', () => {
    const plugin = findPlugin(repoRoot, 'web');
    expect(plugin).toBeDefined();
    expect(plugin?.dir).toContain('web');
  });

  it('找不到的 client 返回 undefined（不抛错）', () => {
    expect(findPlugin(repoRoot, '不存在的客户端')).toBeUndefined();
  });

  it('输出按 client 排序（稳定）', () => {
    const a = discoverPlugins(repoRoot).map((p) => p.client);
    const b = discoverPlugins(repoRoot).map((p) => p.client);
    expect(a).toEqual(b);
    expect([...a].sort()).toEqual(a);
  });
});

import { describe, expect, it, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCodial } from '../src/kernel/codial.js';
import { FactsStore, FACTS_VERSION, StaleFactsError } from '../src/kernel/store/factsStore.js';
import { startServer } from '../src/expose/http/index.js';

/**
 * ★★★ v16.1 回归测试：**过期事实层的死锁**。
 *
 * ★ 曾经的 bug（实测）：
 *
 *   事实层是 v1（过期）
 *      └─→ /api/units  → 409 STALE_FACTS   ✅ 预期行为（提示重扫）
 *      └─→ /api/scan   → 409 STALE_FACTS   ❌ 死锁！扫描自己也被过期挡住
 *            └─→ 前端「重新扫描」按钮永远修不好
 *
 *   根因：`codial.scan()` 为了保留语义字段要读 previous，
 *         而 `FactsStore.read()` 在过期时抛 StaleFactsError。
 *
 * ★ 修复：
 *   1. `FactsStore.readTolerant()` —— 过期时**抢救语义字段**返回，不抛错。
 *   2. `codial.scan()` 用宽容读取。
 *   3. `/api/scan` 兜底：绝不返回 409。
 *
 * ★ 本文件覆盖：
 *   ① `read()` 过期时仍抛错（严格模式不能被削弱）
 *   ② `readTolerant()` 过期时返回抢救后的语义字段
 *   ③ `readTolerant()` 文件损坏时不抛错
 *   ④ `scan()` 在过期事实层上成功，并写出 v2
 *   ⑤ `/api/scan` 在过期事实层上返回 200
 *   ⑥ 扫描后语义字段没丢
 */

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'codial-stale-'));

// ── 造一个最小 Java 工程 ──
const projectDir = path.join(tmpRoot, 'backend');
await fs.mkdir(path.join(projectDir, 'src'), { recursive: true });
await fs.writeFile(
  path.join(projectDir, 'src', 'UserController.java'),
  [
    '@RestController',
    '@RequestMapping("/api/users")',
    'public class UserController {',
    '  @GetMapping("/{id}")',
    '  public String get() { return "ok"; }',
    '}',
  ].join('\n'),
  'utf8',
);

// ── 造工作区 ──
const workspaceDir = path.join(tmpRoot, 'ws');
await fs.mkdir(path.join(workspaceDir, 'codial'), { recursive: true });
await fs.writeFile(
  path.join(workspaceDir, 'codial', 'workspace.json'),
  JSON.stringify(
    {
      version: 1,
      name: 'stale-ws',
      projects: [
        { id: 'backend', name: '后端', path: '../backend', scan: { stacks: ['java'], roots: [] } },
      ],
      databases: [],
      modules: [{ id: 'user', name: '用户', paths: [] }],
      standards: [],
    },
    null,
    2,
  ),
  'utf8',
);

process.env.CODIAL_HOME = path.join(tmpRoot, 'home');

const factsFile = path.join(workspaceDir, 'codial', 'facts.json');

// ── HTTP 服务（模块级启动）──
const port = 3973;
const server = await startServer({ root: workspaceDir, port, host: '127.0.0.1' });

/** 写一份「过期」的 v1 事实层（带语义字段，用来验证抢救）。 */
async function writeStaleFacts(): Promise<void> {
  await fs.writeFile(
    factsFile,
    JSON.stringify(
      {
        version: 1, // ★ 过期 —— 当前内核要求 2
        generatedAt: '2026-11-01T00:00:00.000Z',
        project: { name: 'stale-ws' },
        modules: [
          {
            id: 'user',
            name: '用户模块',
            summary: '这是人写的摘要，不能丢',
            purpose: '管理用户',
            owner: '张三',
            notes: '备注',
            codeUnits: [{ id: 'old-unit' }],
          },
        ],
        bindings: [],
        // ★ 老 schema：role 是字符串，不是对象 —— 结构校验必然失败
        units: [{ id: 'old-unit', role: 'primary' }],
        entries: [],
        chains: [],
        methodEdges: [],
        tables: [],
      },
      null,
      2,
    ),
    'utf8',
  );
}

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

describe('① 严格读取不能被削弱', () => {
  beforeEach(async () => {
    await writeStaleFacts();
  });

  it('read() 在版本号过期时仍抛 StaleFactsError', async () => {
    const store = new FactsStore(workspaceDir);
    await expect(store.read()).rejects.toBeInstanceOf(StaleFactsError);
  });

  it('read() 的错误带上 foundVersion / expectedVersion', async () => {
    const store = new FactsStore(workspaceDir);
    try {
      await store.read();
      expect.fail('应该抛错');
    } catch (err) {
      expect(err).toBeInstanceOf(StaleFactsError);
      const e = err as StaleFactsError;
      expect(e.foundVersion).toBe(1);
      expect(e.expectedVersion).toBe(FACTS_VERSION);
    }
  });
});

describe('② 宽容读取：抢救语义字段', () => {
  beforeEach(async () => {
    await writeStaleFacts();
  });

  it('readTolerant() 过期时不抛错', async () => {
    const store = new FactsStore(workspaceDir);
    await expect(store.readTolerant()).resolves.not.toThrow();
  });

  it('readTolerant() 抢救回了模块语义字段', async () => {
    const store = new FactsStore(workspaceDir);
    const facts = await store.readTolerant();
    expect(facts).not.toBeNull();
    const mod = facts!.modules.find((m) => m.id === 'user');
    expect(mod).toBeDefined();
    expect(mod!.summary).toBe('这是人写的摘要，不能丢');
    expect(mod!.purpose).toBe('管理用户');
    expect(mod!.owner).toBe('张三');
    expect(mod!.notes).toBe('备注');
  });

  it('readTolerant() 不抢救结构字段（units/methodEdges 要干净）', async () => {
    const store = new FactsStore(workspaceDir);
    const facts = await store.readTolerant();
    expect(facts!.units).toHaveLength(0);
    expect(facts!.methodEdges).toHaveLength(0);
    expect(facts!.chains).toHaveLength(0);
    expect(facts!.entries).toHaveLength(0);
  });

  it('readTolerant() 不带结构字段（老 codeUnits 不会被带回来）', async () => {
    const store = new FactsStore(workspaceDir);
    const facts = await store.readTolerant();
    const mod = facts!.modules.find((m) => m.id === 'user');
    expect(mod!.codeUnits).toBeUndefined();
  });
});

describe('③ 宽容读取：文件损坏也不卡死', () => {
  it('facts.json 是坏 JSON 时 readTolerant() 不抛错', async () => {
    await fs.writeFile(factsFile, '{ this is not json', 'utf8');
    const store = new FactsStore(workspaceDir);
    const facts = await store.readTolerant();
    // ★ 坏 JSON → 救不了 → 返回 null（而不是抛错卡死扫描）
    expect(facts).toBeNull();
  });

  it('facts.json 不存在时 readTolerant() 返回空事实', async () => {
    await fs.rm(factsFile, { force: true });
    const store = new FactsStore(workspaceDir);
    const facts = await store.readTolerant();
    expect(facts).not.toBeNull();
    expect(facts!.version).toBe(FACTS_VERSION);
  });
});

describe('④ 扫描在过期事实层上必须成功', () => {
  beforeEach(async () => {
    await writeStaleFacts();
  });

  it('scan() 不抛错', async () => {
    const codial = createCodial(workspaceDir);
    await expect(codial.scan()).resolves.toBeDefined();
  });

  it('scan() 后 facts.json 升级到 v2', async () => {
    const codial = createCodial(workspaceDir);
    await codial.scan();
    const raw = JSON.parse(await fs.readFile(factsFile, 'utf8'));
    expect(raw.version).toBe(FACTS_VERSION);
  });

  it('scan() 后语义字段仍然在（没被丢掉）', async () => {
    const codial = createCodial(workspaceDir);
    await codial.scan();
    const raw = JSON.parse(await fs.readFile(factsFile, 'utf8'));
    const mod = (raw.modules ?? []).find((m: { id: string }) => m.id === 'user');
    expect(mod).toBeDefined();
    expect(mod.summary).toBe('这是人写的摘要，不能丢');
    expect(mod.owner).toBe('张三');
  });

  it('scan() 后事实层可以被严格读取（不再过期）', async () => {
    const codial = createCodial(workspaceDir);
    await codial.scan();
    const store = new FactsStore(workspaceDir);
    const facts = await store.read();
    expect(facts.version).toBe(FACTS_VERSION);
    expect(facts.units.length).toBeGreaterThan(0);
  });
});

describe('⑤ HTTP 层：/api/scan 绝不返回 409', () => {
  it('内容接口在过期事实层上返 409 STALE_FACTS（预期行为）', async () => {
    await writeStaleFacts();
    const res = await fetch(`http://127.0.0.1:${port}/api/units`);
    expect(res.status).toBe(409);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe('STALE_FACTS');
  });

  it('★ /api/scan 在过期事实层上返 200（死锁修复）', async () => {
    await writeStaleFacts();
    const res = await fetch(`http://127.0.0.1:${port}/api/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    // ★ 关键断言：不再是 409
    expect(res.status).toBe(200);
  });

  it('★ 扫描成功后内容接口恢复 200', async () => {
    await writeStaleFacts();
    await fetch(`http://127.0.0.1:${port}/api/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    const res = await fetch(`http://127.0.0.1:${port}/api/units`);
    expect(res.status).toBe(200);
  });
});

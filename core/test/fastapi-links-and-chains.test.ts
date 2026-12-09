import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { scanWorkspace } from '../src/kernel/scan/index.js';
import { buildLinks } from '../src/kernel/scan/links.js';
import type { WorkspaceConfig } from '../src/model/index.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

describe('FastAPI 关联解析与方法链路对比测试', () => {
  it('accurately links multi-module FastAPI files with identical filenames (service.py / repo.py)', async () => {
    const root = await makeTempDir('codial-fastapi-links-');
    const pyRoot = path.join(root, 'py-api');
    await fs.mkdir(path.join(pyRoot, 'app', 'auth'), { recursive: true });
    await fs.mkdir(path.join(pyRoot, 'app', 'order'), { recursive: true });

    await fs.writeFile(
      path.join(pyRoot, 'app', 'auth', 'router.py'),
      [
        'from fastapi import APIRouter, Depends',
        'from .service import login_user',
        '',
        'router = APIRouter(prefix="/auth")',
        '',
        'def get_auth_service():',
        '    return login_user',
        '',
        '@router.post("/login")',
        'async def login(username: str, svc=Depends(get_auth_service)):',
        '    return await login_user(username)',
        '',
      ].join('\n'),
    );
    await fs.writeFile(
      path.join(pyRoot, 'app', 'auth', 'service.py'),
      [
        'from app.auth.repo import find_user',
        '',
        'async def login_user(username: str):',
        '    return await find_user(username)',
        '',
      ].join('\n'),
    );
    await fs.writeFile(
      path.join(pyRoot, 'app', 'auth', 'repo.py'),
      [
        'from sqlalchemy.ext.asyncio import AsyncSession',
        '',
        'async def find_user(session: AsyncSession, username: str):',
        '    return await session.execute("SELECT 1")',
        '',
      ].join('\n'),
    );

    await fs.writeFile(
      path.join(pyRoot, 'app', 'order', 'router.py'),
      [
        'from fastapi import APIRouter',
        'from app.order.service import create_order',
        '',
        'router = APIRouter(prefix="/orders")',
        '',
        '@router.post("/")',
        'async def submit_order(item_id: int):',
        '    return await create_order(item_id)',
        '',
      ].join('\n'),
    );
    await fs.writeFile(
      path.join(pyRoot, 'app', 'order', 'service.py'),
      [
        'from .repo import insert_order',
        '',
        'async def create_order(item_id: int):',
        '    return await insert_order(item_id)',
        '',
      ].join('\n'),
    );
    await fs.writeFile(
      path.join(pyRoot, 'app', 'order', 'repo.py'),
      [
        'from sqlalchemy.ext.asyncio import AsyncSession',
        '',
        'async def insert_order(session: AsyncSession, item_id: int):',
        '    return await session.execute("INSERT INTO orders VALUES (1)")',
        '',
      ].join('\n'),
    );

    const cfg: WorkspaceConfig = {
      version: 1,
      name: 'fastapi-test',
      projects: [{ id: 'py-api', name: 'FastAPI', path: 'py-api', scan: { stacks: ['python'] } }],
      databases: [],
      modules: [],
      standards: [],
      staleDays: 14,
    };

    const facts = await scanWorkspace(root, cfg);
    const units = facts.units ?? [];
    const links = buildLinks(units, { dbIds: [] });

    const authRouter = units.find((u) => u.fqn === 'app.auth.router')!;
    const authService = units.find((u) => u.fqn === 'app.auth.service')!;
    const authRepo = units.find((u) => u.fqn === 'app.auth.repo')!;
    const orderRouter = units.find((u) => u.fqn === 'app.order.router')!;
    const orderService = units.find((u) => u.fqn === 'app.order.service')!;
    const orderRepo = units.find((u) => u.fqn === 'app.order.repo')!;

    expect(authRouter).toBeDefined();
    expect(orderService).toBeDefined();

    // 1. unit.deps populated for Python Depends / ctor injection
    expect(authRouter.deps?.length).toBeGreaterThanOrEqual(1);
    expect(authRouter.deps?.some((d) => d.via === '参数注入')).toBe(true);

    // 2. No cross-module mis-linking on duplicate filenames (service.py / repo.py)
    const codeLinks = links.filter((l) => l.kind === 'code');
    expect(codeLinks.some((l) => l.from === authRouter.id && l.to === authService.id)).toBe(true);
    expect(codeLinks.some((l) => l.from === authRouter.id && l.to === orderService.id)).toBe(false);
    expect(codeLinks.some((l) => l.from === orderRouter.id && l.to === orderService.id)).toBe(true);
    expect(codeLinks.some((l) => l.from === orderRouter.id && l.to === authService.id)).toBe(false);
    expect(codeLinks.some((l) => l.from === orderService.id && l.to === orderRepo.id)).toBe(true);
    expect(codeLinks.some((l) => l.from === authService.id && l.to === authRepo.id)).toBe(true);

    // 3. Bare imported function calls captured in MethodSig.calls & methodEdges
    const submitMethod = orderRouter.methods?.find((m) => m.name === 'submit_order');
    expect(submitMethod?.calls?.some((c) => c.target === 'create_order')).toBe(true);

    const methodEdges = facts.methodEdges ?? [];
    expect(
      methodEdges.some(
        (e) =>
          e.from === `${orderRouter.id}#submit_order` &&
          e.to === `${orderService.id}#create_order`,
      ),
    ).toBe(true);
    expect(
      methodEdges.some(
        (e) =>
          e.from === `${orderService.id}#create_order` &&
          e.to === `${orderRepo.id}#insert_order`,
      ),
    ).toBe(true);
  });
});

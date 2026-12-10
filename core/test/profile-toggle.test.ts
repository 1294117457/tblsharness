import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createCodial } from '../src/kernel/codial.js';
import { listProfiles } from '../src/kernel/taxonomy/profiles/index.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

describe('框架增强规则开关（通用基础 vs Spring 增强对比）', () => {
  it('lists generic-io and framework enhancement profiles', () => {
    const profiles = listProfiles();
    const ids = profiles.map((p) => p.id);
    expect(ids).toContain('generic-io');
    expect(ids).toContain('spring');
    expect(ids).toContain('mybatis-plus');
    expect(ids).toContain('fastapi');
    expect(ids).toContain('vue-react');
    expect(profiles.find((p) => p.id === 'generic-io')?.generic).toBe(true);
    expect(profiles.find((p) => p.id === 'spring')?.generic).toBe(false);
  });

  it('toggles spring profile off to observe pure generic classification vs spring enhancement', async () => {
    const ws = await makeTempDir('codial-profile-toggle-');
    const proj = path.join(ws, 'app');
    await fs.mkdir(path.join(proj, 'src', 'main', 'java', 'com', 'demo'), { recursive: true });

    // 仅靠 Spring @Service 标记、无其他外部调用与入向引用的孤立类：
    // - 开启 Spring 规则包 → @Service 给到 function / framework-hint
    // - 关闭 Spring 规则包 → 仅通用基础规则，不认 @Service，落入 unclassified
    await fs.writeFile(
      path.join(proj, 'src', 'main', 'java', 'com', 'demo', 'AnnotatedOnlyBean.java'),
      [
        'package com.demo;',
        'import org.springframework.web.bind.annotation.RestController;',
        '@RestController',
        'public class AnnotatedOnlyBean {',
        '  private int count = 0;',
        '  public String ping() { count++; return "ok"; }',
        '  public int count() { return count; }',
        '}',
        '',
      ].join('\n'),
    );

    const codial = createCodial(ws);
    await codial.addProject({ id: 'app', path: proj, stack: 'java' });

    // 1) 默认开启 Spring 增强
    const withSpring = await codial.scan();
    const uWithSpring = withSpring.units?.find((u) => u.fqn === 'com.demo.AnnotatedOnlyBean');
    expect(uWithSpring?.role.category).toBe('component');
    expect(uWithSpring?.role.layer).toBe('entry');
    expect(uWithSpring?.role.roleSource).toBe('fact');

    // 2) 关闭 Spring 增强，只用基础通用规则
    await codial.saveProfiles({ genericOnly: false, enabled: { spring: false } });
    const savedProfiles = await codial.getProfiles();
    expect(savedProfiles.active.enabled?.spring).toBe(false);

    const withoutSpring = await codial.scan();
    const uWithoutSpring = withoutSpring.units?.find((u) => u.fqn === 'com.demo.AnnotatedOnlyBean');
    expect(uWithoutSpring?.role.layer).not.toBe('entry');
    expect(uWithoutSpring?.role.roleSource).not.toBe('fact');

    // 3) 也可以通过 genericOnly: true 一键关闭全部框架增强
    const genericOnlyScan = await codial.scan({ profiles: { genericOnly: true } });
    const uGenericOnly = genericOnlyScan.units?.find((u) => u.fqn === 'com.demo.AnnotatedOnlyBean');
    expect(uGenericOnly?.role.layer).not.toBe('entry');
    expect(uGenericOnly?.role.roleSource).not.toBe('fact');
  });
});

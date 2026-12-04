import { describe, expect, it } from 'vitest';
import { globMatch, inferModuleCandidates } from '../src/kernel/scan/adapter.js';
import { normalizeRoutePath } from '../src/kernel/scan/index.js';
import { appendToSection } from '../src/kernel/store/requirementStore.js';
import { parseFrontmatter, updateFrontmatter } from '../src/kernel/util/frontmatter.js';
import { normalizeTables } from '../src/kernel/connection/tbls.js';

describe('globMatch', () => {
  it('matches ** across directories', () => {
    expect(globMatch('backend/src/com/x/account/service/A.java', 'backend/**/account/**')).toBe(true);
    expect(globMatch('frontend/src/features/auth/api.ts', 'backend/**/account/**')).toBe(false);
  });

  it('does not treat collect as collector', () => {
    expect(globMatch('src/features/collect/api.ts', 'src/features/collector/**')).toBe(false);
    expect(globMatch('src/features/collector/api.ts', 'src/features/collector/**')).toBe(true);
  });
});

describe('inferModuleCandidates', () => {
  it('returns evidence-bearing candidates', () => {
    const candidates = inferModuleCandidates('backend/src/account/UserService.java', {
      projectId: 'backend',
      root: '/workspace/backend',
      file: 'backend/src/account/UserService.java',
      modulePaths: [{ id: 'account', paths: ['backend/**/account/**'] }],
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ module: 'account', via: 'path' });
    expect(candidates[0]!.confidence).toBeGreaterThan(0);
  });

  it('respects project scope', () => {
    const candidates = inferModuleCandidates('src/account/api.ts', {
      projectId: 'frontend',
      root: '/workspace/frontend',
      file: 'src/account/api.ts',
      modulePaths: [{ id: 'account', paths: ['**/account/**'], projectId: 'backend' }],
    });
    expect(candidates).toHaveLength(0);
  });
});

describe('normalizeRoutePath', () => {
  it('normalizes slashes and templates', () => {
    expect(normalizeRoutePath('/api/users/')).toBe('/api/users');
    expect(normalizeRoutePath('api/users')).toBe('/api/users');
    expect(normalizeRoutePath('/api/users/${id}')).toBe('/api/users/{param}');
  });
});

describe('tbls snapshots', () => {
  it('normalizes tbls tables and strips the default schema', () => {
    const tables = normalizeTables({
      tables: [{
        name: 'public.users',
        columns: [{ name: 'id', type: 'integer', nullable: false, primary: true }],
      }],
    }, { id: 'biz', defaultSchema: 'public' });
    expect(tables[0]).toMatchObject({ db: 'biz', key: 'users', schema: 'public' });
    expect(tables[0]?.columns[0]).toMatchObject({ name: 'id', primaryKey: true });
  });
});

describe('frontmatter', () => {
  it('updates frontmatter without touching body', () => {
    const source = '---\nid: REQ-0001\nstatus: draft\n---\n\n## Background\n\nkeep me\n';
    const next = updateFrontmatter(source, { status: 'agreed' });
    expect(next).toContain('status: agreed');
    expect(next).toContain('keep me');
    expect(parseFrontmatter(next).data.id).toBe('REQ-0001');
  });

  it('appends to a section', () => {
    const next = appendToSection('## A\n\na\n\n## B\n\nb\n', 'A', 'new');
    expect(next).toContain('a\n\nnew');
    expect(next).toContain('## B');
  });
});

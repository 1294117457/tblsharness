import fs from 'node:fs/promises';
import type { TableSnapshot, WorkspaceConfig, WorkspaceDatabase } from '../model/index.js';
import {
  CONNECTION_DRIVERS,
  CUSTOM_DSN_EXAMPLES,
  connectionLabel,
  defaultConnectionName,
  validateProfile,
  type ConnectionDriver,
  type ConnectionProfile,
} from '../kernel/connection/profile.js';
import { probeTblsVersion, resolveTblsPath } from '../kernel/connection/resolver.js';
import { readSnapshot, runTbls } from '../kernel/connection/tbls.js';
import type { ServiceContext } from './types.js';
import type { WorkspaceService } from './workspaceService.js';

export class DatabaseService {
  constructor(
    private readonly ctx: ServiceContext,
    private readonly workspaces: WorkspaceService,
  ) {}

  dbSnapshotFile(id: string): string {
    const safe = id.replace(/[^A-Za-z0-9_-]/g, '_');
    return `${this.ctx.paths.dbDir}/${safe}.json`;
  }

  async listDatabases(): Promise<WorkspaceDatabase[]> {
    const cfg = await this.ctx.getWorkspace();
    return Promise.all(
      (cfg.databases ?? []).map(async (db) => {
        const snap = await readSnapshot(this.dbSnapshotFile(db.id)).catch(() => null);
        const profile = await this.ctx.connectionStore.read(db.id);
        return {
          ...db,
          endpoint: db.endpoint ?? (profile ? connectionLabel(profile) : undefined),
          lastSnapshotAt: snap?.generatedAt ?? db.lastSnapshotAt,
          tableCount: snap?.tables.length ?? db.tableCount,
        };
      }),
    );
  }

  async saveDatabase(input: WorkspaceDatabase): Promise<WorkspaceConfig> {
    if (!input.id?.trim()) throw new Error('数据库 id 必填');
    const cfg = await this.ctx.getWorkspace();
    cfg.databases = cfg.databases ?? [];
    const index = cfg.databases.findIndex((d) => d.id === input.id);
    const next: WorkspaceDatabase = { ...input, lastError: undefined };
    if (index >= 0) cfg.databases[index] = { ...cfg.databases[index], ...next };
    else cfg.databases.push(next);
    await this.workspaces.writeWorkspace(cfg);
    return cfg;
  }

  async removeDatabase(id: string): Promise<WorkspaceConfig> {
    const cfg = await this.ctx.getWorkspace();
    const before = cfg.databases?.length ?? 0;
    cfg.databases = (cfg.databases ?? []).filter((d) => d.id !== id);
    if ((cfg.databases?.length ?? 0) === before) throw new Error(`数据库不存在：${id}`);
    await this.workspaces.writeWorkspace(cfg);
    await this.ctx.connectionStore.remove(id).catch(() => undefined);
    await fs.rm(this.dbSnapshotFile(id), { force: true }).catch(() => undefined);
    return cfg;
  }

  drivers(): { drivers: typeof CONNECTION_DRIVERS; dsnExamples: typeof CUSTOM_DSN_EXAMPLES } {
    return { drivers: CONNECTION_DRIVERS, dsnExamples: CUSTOM_DSN_EXAMPLES };
  }

  async connectionInfo(id: string): Promise<{
    driver?: ConnectionDriver;
    endpoint?: string;
    hasPassword: boolean;
    defaultSchema?: string;
  }> {
    const cfg = await this.ctx.getWorkspace();
    const db = (cfg.databases ?? []).find((d) => d.id === id);
    const profile = await this.ctx.connectionStore.read(id);
    return {
      driver: (profile?.driver ?? db?.driver) as ConnectionDriver | undefined,
      endpoint: profile ? connectionLabel(profile) : db?.endpoint,
      hasPassword: Boolean(profile?.password || profile?.dsn),
      defaultSchema: db?.defaultSchema,
    };
  }

  async testConnection(
    profile: ConnectionProfile,
    options: { defaultSchema?: string; include?: string[]; exclude?: string[] } = {},
  ): Promise<{ ok: true; tables: number; relations: number; elapsedMs: number }> {
    const errors = validateProfile(profile);
    const first = Object.values(errors)[0];
    if (first) throw new Error(first);
    const db: WorkspaceDatabase = {
      id: 'test',
      driver: profile.driver,
      defaultSchema: options.defaultSchema,
      include: options.include,
      exclude: options.exclude,
    };
    const started = Date.now();
    const { schema } = await runTbls({
      workspaceRoot: this.ctx.root,
      db,
      profile,
      snapshotFile: this.dbSnapshotFile('__test__'),
      timeoutMs: 120_000,
    });
    return {
      ok: true,
      tables: schema.tables.length,
      relations: schema.relations?.length ?? 0,
      elapsedMs: Date.now() - started,
    };
  }

  async saveConnection(input: {
    id: string;
    profile: ConnectionProfile;
    defaultSchema?: string;
    include?: string[];
    exclude?: string[];
    tblsPath?: string;
  }): Promise<{ db: WorkspaceDatabase; tables: number }> {
    if (!input.id?.trim()) throw new Error('数据库 id 必填');
    const cfg = await this.ctx.getWorkspace();
    const existing = (cfg.databases ?? []).find((d) => d.id === input.id);
    const saved = await this.ctx.connectionStore.read(input.id);

    let profile = input.profile;
    if (!input.profile.password && saved?.driver === input.profile.driver && saved.password) {
      profile = { ...profile, password: saved.password };
    }
    if (
      input.profile.driver === 'custom' &&
      !input.profile.dsn?.trim() &&
      saved?.driver === 'custom' &&
      saved.dsn
    ) {
      profile = { ...profile, dsn: saved.dsn };
    }
    const errors = validateProfile(profile, { passwordOptional: Boolean(existing) });
    const first = Object.values(errors)[0];
    if (first) throw new Error(first);

    await this.ctx.connectionStore.save(input.id, profile);
    const db: WorkspaceDatabase = {
      id: input.id,
      name: existing?.name ?? defaultConnectionName(profile),
      driver: profile.driver,
      defaultSchema: input.defaultSchema?.trim() || existing?.defaultSchema,
      endpoint: connectionLabel(profile),
      include: input.include ?? existing?.include,
      exclude: input.exclude ?? existing?.exclude,
      tblsPath: input.tblsPath ?? existing?.tblsPath,
    };

    let tables = 0;
    let lastError: string | undefined;
    try {
      const { schema } = await runTbls({
        workspaceRoot: this.ctx.root,
        db,
        profile,
        snapshotFile: this.dbSnapshotFile(input.id),
      });
      tables = schema.tables.length;
      db.lastSnapshotAt = new Date().toISOString();
      db.tableCount = tables;
    } catch (e) {
      lastError = (e as Error).message;
      db.lastError = lastError;
    }

    cfg.databases = cfg.databases ?? [];
    const index = cfg.databases.findIndex((d) => d.id === input.id);
    if (index >= 0) cfg.databases[index] = { ...cfg.databases[index], ...db };
    else cfg.databases.push(db);
    await this.workspaces.writeWorkspace(cfg);
    if (lastError) throw new Error(lastError);
    return { db, tables };
  }

  async snapshotDatabase(id: string): Promise<unknown> {
    const cfg = await this.ctx.getWorkspace();
    const db = (cfg.databases ?? []).find((d) => d.id === id);
    if (!db) throw new Error(`数据库不存在：${id}`);
    const profile = await this.ctx.connectionStore.read(id);
    if (!profile) throw new Error(`连接 ${id} 没有凭据，请重新添加连接。`);
    try {
      const { schema } = await runTbls({
        workspaceRoot: this.ctx.root,
        db,
        profile,
        snapshotFile: this.dbSnapshotFile(id),
      });
      await this.saveDatabase({
        ...db,
        lastSnapshotAt: new Date().toISOString(),
        tableCount: schema.tables.length,
        lastError: undefined,
      });
      await this.syncTablesIntoFacts(cfg);
      return readSnapshot(this.dbSnapshotFile(id));
    } catch (e) {
      await this.saveDatabase({ ...db, lastError: (e as Error).message });
      throw e;
    }
  }

  private async syncTablesIntoFacts(config: WorkspaceConfig): Promise<void> {
    const facts = await this.ctx.factsStore.read();
    facts.tables = await this.collectTables(config);
    await this.ctx.factsStore.write(facts);
  }

  async collectTables(config: WorkspaceConfig): Promise<TableSnapshot[]> {
    const out: TableSnapshot[] = [];
    for (const db of config.databases ?? []) {
      const snap = await readSnapshot(this.dbSnapshotFile(db.id)).catch(() => null);
      if (!snap?.tables?.length) continue;
      for (const t of snap.tables) {
        out.push({ ...t, db: t.db ?? db.id });
      }
    }
    return out;
  }

  async tables(filter?: { dbId?: string; key?: string }): Promise<TableSnapshot[]> {
    const cfg = await this.ctx.getWorkspace();
    let tables = await this.collectTables(cfg);
    if (filter?.dbId) tables = tables.filter((t) => t.db === filter.dbId);
    if (filter?.key) tables = tables.filter((t) => t.key === filter.key);
    return tables;
  }

  async databaseSnapshot(id: string): Promise<unknown> {
    const cfg = await this.ctx.getWorkspace();
    if (!(cfg.databases ?? []).some((d) => d.id === id)) throw new Error(`数据库不存在：${id}`);
    return readSnapshot(this.dbSnapshotFile(id)) ?? { db: id, tables: [], generatedAt: undefined };
  }

  async tblsStatus(configured?: string): Promise<{
    ok: boolean;
    version?: string;
    resolvedPath?: string;
    error?: string;
  }> {
    try {
      const resolved = await resolveTblsPath(this.ctx.root, configured);
      const info = await probeTblsVersion(resolved);
      return { ok: info.ok, version: info.version, resolvedPath: info.resolvedPath, error: info.error };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }
}

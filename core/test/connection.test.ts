import { describe, expect, it } from 'vitest';
import {
  CONNECTION_DRIVERS,
  buildDsn,
  defaultConnectionName,
  defaultSecurity,
  describeProfile,
  isLocalHost,
  parseStoredConnection,
  serializeConnection,
  validateProfile,
} from '../src/kernel/connection/profile.js';

describe('buildDsn', () => {
  it('builds a postgres DSN with encoded credentials', () => {
    const dsn = buildDsn({
      version: 1,
      driver: 'postgres',
      host: 'db.local',
      port: 5432,
      database: 'orders',
      user: 'read@er',
      password: 'p@ss/word',
      security: 'disable',
    });
    expect(dsn).toBe('postgres://read%40er:p%40ss%2Fword@db.local:5432/orders?sslmode=disable&connect_timeout=10');
  });

  it('builds a sqlite DSN in read-only mode', () => {
    const dsn = buildDsn({ version: 1, driver: 'sqlite', file: 'C:\\data\\my app.db' });
    expect(dsn).toBe('sqlite:///C:/data/my%20app.db?mode=ro');
  });

  it('keeps a custom DSN as-is', () => {
    const dsn = buildDsn({ version: 1, driver: 'custom', dsn: 'bigquery://p/d' });
    expect(dsn).toBe('bigquery://p/d');
  });

  it('uses the driver default port', () => {
    const dsn = buildDsn({ version: 1, driver: 'mysql', host: 'h', database: 'd', user: 'u', password: 'p', security: 'false' });
    expect(dsn).toContain('mysql://u:p@h:3306/d');
  });
});

describe('validateProfile', () => {
  it('requires the fields the driver needs', () => {
    const errors = validateProfile({ version: 1, driver: 'postgres' });
    expect(errors.host).toBeTruthy();
    expect(errors.database).toBeTruthy();
    expect(errors.user).toBeTruthy();
  });

  it('rejects a host with illegal characters', () => {
    const errors = validateProfile({ version: 1, driver: 'postgres', host: 'a b/c', database: 'd', user: 'u' });
    expect(errors.host).toContain('主机地址');
  });

  it('requires a scheme for custom DSNs', () => {
    const errors = validateProfile({ version: 1, driver: 'custom', dsn: 'no-scheme' });
    expect(errors.dsn).toContain('scheme');
  });

  it('treats the password as optional when editing', () => {
    const errors = validateProfile(
      { version: 1, driver: 'postgres', host: 'h', database: 'd', user: 'u' },
      { passwordOptional: true },
    );
    expect(errors.password).toBeUndefined();
  });
});

describe('connection naming and display', () => {
  it('names a connection after the database', () => {
    expect(defaultConnectionName({ version: 1, driver: 'postgres', database: 'orders' })).toBe('PostgreSQL · orders');
  });

  it('never leaks the password in the description', () => {
    const text = describeProfile({ version: 1, driver: 'postgres', host: 'h', port: 5432, database: 'd', user: 'u', password: 'secret' });
    expect(text).not.toContain('secret');
    expect(text).toContain('u@h:5432/d');
  });

  it('masks the password inside a custom DSN', () => {
    expect(describeProfile({ version: 1, driver: 'custom', dsn: 'mongodb://u:pw@h/db' })).toBe('mongodb://u:****@h/db');
  });
});

describe('security defaults', () => {
  it('does not encrypt locally but encrypts remotely', () => {
    expect(defaultSecurity('postgres', 'localhost')).toBe('disable');
    expect(defaultSecurity('postgres', 'db.remote')).toBe('require');
    expect(isLocalHost('127.0.0.1')).toBe(true);
    expect(isLocalHost('db.remote')).toBe(false);
  });
});

describe('credential round trip', () => {
  it('serializes and parses a profile', () => {
    const profile = { version: 1 as const, driver: 'postgres' as const, host: 'h', database: 'd', user: 'u', password: 'p' };
    const parsed = parseStoredConnection(serializeConnection(profile));
    expect(parsed).toMatchObject({ driver: 'postgres', host: 'h', password: 'p' });
  });

  it('treats a bare DSN as a custom connection', () => {
    expect(parseStoredConnection('postgres://h/db')).toMatchObject({ driver: 'custom', dsn: 'postgres://h/db' });
  });
});

describe('drivers', () => {
  it('exposes the same drivers as the extension', () => {
    expect(CONNECTION_DRIVERS.map((d) => d.id)).toEqual([
      'postgres', 'mysql', 'mariadb', 'sqlserver', 'sqlite', 'clickhouse', 'redshift', 'custom',
    ]);
  });
});

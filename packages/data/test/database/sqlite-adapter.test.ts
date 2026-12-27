import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  configOverrides,
  createLogger,
  DatabaseType,
  ErrorCode
} from '@appweaver/common';
import {
  prepareDatabaseReset,
  sqliteAdapter
} from '../../database/sqlite-adapter';

describe('sqlite-adapter', () => {
  let dir: string;
  let url: string;
  let warn: jest.SpyInstance;

  const query = async (
    connection: Awaited<
      ReturnType<ReturnType<typeof sqliteAdapter>['connect']>
    >,
    sql: string
  ) =>
    (await connection.queryRaw({ sql, args: [], argTypes: [] })).rows[0]?.[0];

  /** The journal mode a new connection of the database runs in. */
  const journalMode = async (mode?: string, database = url) => {
    configOverrides.DATABASE_SQLITE_JOURNAL_MODE = mode;
    const connection = await sqliteAdapter(database).connect();
    try {
      return await query(connection, 'PRAGMA journal_mode');
    } finally {
      await connection.dispose();
    }
  };

  /** A connection of another process, reading the database. */
  const open = async () => {
    const connection = await sqliteAdapter(url).connect();
    await query(connection, 'SELECT count(*) FROM sqlite_master');
    return connection;
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-sqlite-'));
    url = `file:${dir}/app.db`;
    configOverrides.DATABASE_URL = url;
    warn = jest.spyOn(createLogger('database'), 'warn').mockImplementation();
  });

  afterEach(() => {
    warn.mockRestore();
    delete configOverrides.DATABASE_URL;
    delete configOverrides.DATABASE_TYPE;
    delete configOverrides.DATABASE_SQLITE_JOURNAL_MODE;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('sqliteAdapter', () => {
    test('leaves the journal mode of the database without a config', async () => {
      expect(await journalMode()).toBe('delete');

      expect(await journalMode('wal')).toBe('wal');
      expect(await journalMode()).toBe('wal');
      expect(warn).not.toHaveBeenCalled();
    });

    test('sets the default journal mode back', async () => {
      await journalMode('wal');

      expect(await journalMode('delete')).toBe('delete');
      expect(warn).not.toHaveBeenCalled();
    });

    test('warns about a database that has no such journal mode', async () => {
      expect(await journalMode('wal', ':memory:')).toBe('memory');

      expect(warn).toHaveBeenCalledWith(
        'The SQLite database stays in the journal mode memory, not wal'
      );
    });

    test('uses a database open elsewhere in its journal mode, with a warning', async () => {
      await journalMode('wal');
      const other = await open();

      try {
        expect(await journalMode('delete')).toBe('wal');
      } finally {
        await other.dispose();
      }

      expect(warn).toHaveBeenCalledWith(
        expect.any(Error),
        'Cannot set the journal mode of the SQLite database to delete, which needs the only connection to it'
      );
    });
  });

  describe('prepareDatabaseReset', () => {
    test('writes the log back into the file and removes it', async () => {
      await journalMode('wal');
      const connection = await open();
      await connection.executeScript('CREATE TABLE posts (id INTEGER)');
      expect(fs.statSync(`${dir}/app.db-wal`).size).toBeGreaterThan(0);
      // The log a killed process leaves
      fs.mkdirSync(`${dir}/killed`);
      for (const file of ['app.db', 'app.db-wal', 'app.db-shm']) {
        fs.copyFileSync(`${dir}/${file}`, `${dir}/killed/${file}`);
      }
      await connection.dispose();
      configOverrides.DATABASE_URL = `file:${dir}/killed/app.db`;

      await prepareDatabaseReset();

      expect(fs.readdirSync(`${dir}/killed`)).toEqual(['app.db']);
      expect(fs.readFileSync(`${dir}/killed/app.db`).toString()).toContain(
        'CREATE TABLE posts'
      );
    });

    test('fails while the database is open elsewhere', async () => {
      await journalMode('wal');
      const other = await open();

      try {
        await expect(prepareDatabaseReset()).rejects.toMatchObject({
          code: ErrorCode.DatabaseOperationFailed,
          message: expect.stringContaining('stop the application first')
        });
      } finally {
        await other.dispose();
      }
    });

    test('leaves a database in the default journal mode alone, open or not', async () => {
      const other = await open();

      try {
        await expect(prepareDatabaseReset()).resolves.toBeUndefined();
      } finally {
        await other.dispose();
      }
    });

    test('lets the reset replace a file that is no database', async () => {
      fs.writeFileSync(`${dir}/app.db`, 'not a database'.repeat(100));

      await expect(prepareDatabaseReset()).resolves.toBeUndefined();
    });

    test('creates no missing file', async () => {
      await prepareDatabaseReset();

      expect(fs.readdirSync(dir)).toEqual([]);
    });

    test('does nothing for another database', async () => {
      configOverrides.DATABASE_URL = 'postgresql://app@localhost:1/db';
      configOverrides.DATABASE_TYPE = DatabaseType.PostgreSQL;

      await expect(prepareDatabaseReset()).resolves.toBeUndefined();
    });
  });
});

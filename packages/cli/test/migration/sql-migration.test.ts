// fkill is ESM only
jest.mock('fkill', () => ({ __esModule: true, default: jest.fn() }));
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configOverrides } from '@appweaver/common';
import { createSqlMigration } from '../../migration/sql-migration';

describe('createSqlMigration', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weaver-sql-'));
    configOverrides.DATABASE_SQL_DIR_PATH = path.join(dir, 'sql');
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    delete configOverrides.DATABASE_SQL_DIR_PATH;
    fs.rmSync(dir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  test('creates a versioned file of the database', async () => {
    expect(await createSqlMigration('post_trgm', 'postgresql')).toBe(0);

    const [file] = fs.readdirSync(path.join(dir, 'sql'));
    expect(file).toMatch(/^\d{14}_post_trgm\.postgresql\.sql$/);
    expect(fs.readFileSync(path.join(dir, 'sql', file), 'utf8')).toContain(
      'appweaver:no-transaction'
    );
  });

  test('creates a file of any database without one', async () => {
    expect(await createSqlMigration('views-setup')).toBe(0);
    expect(fs.readdirSync(path.join(dir, 'sql'))[0]).toMatch(
      /^\d{14}_views-setup\.sql$/
    );
  });

  test.each([
    ['bad name', undefined],
    ['ok', 'oracle']
  ])('refuses the name %j of the database %j', async (name, database) => {
    expect(await createSqlMigration(name, database)).toBe(1);
    expect(fs.existsSync(path.join(dir, 'sql'))).toBe(false);
  });
});

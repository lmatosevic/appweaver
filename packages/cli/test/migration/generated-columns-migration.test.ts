import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configOverrides, ResourceModel } from '@appweaver/common';

const runProcess = jest.fn<Promise<number>, any[]>();
const runProcessOutput = jest.fn();

// fkill is ESM only, and the tests never kill a process
jest.mock('fkill', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('../../utils', () => ({
  ...jest.requireActual('../../utils'),
  runProcess: (...args: any[]) => runProcess(...args),
  runProcessOutput: (...args: any[]) => runProcessOutput(...args)
}));

import {
  GENERATED_COLUMNS_MARKER,
  recordGeneratedColumns
} from '../../migration/generated-columns-migration';

const COLUMN = (expression = `to_tsvector('simple', "title")`) =>
  `ALTER TABLE "Post" ADD COLUMN IF NOT EXISTS "search" tsvector GENERATED ALWAYS AS (${expression}) STORED;`;
const INDEX =
  'CREATE INDEX IF NOT EXISTS "Post_search_idx" ON "Post" USING gin ("search");';

describe('recordGeneratedColumns', () => {
  let dir: string;
  let migrations: string;
  let error: jest.SpyInstance;

  const models = (expression = `to_tsvector('simple', "title")`) =>
    ({
      Post: {
        name: 'Post',
        config: {
          name: 'Post',
          index: [
            { expression: '"search"', type: 'gin', name: 'Post_search_idx' }
          ],
          generatedColumns: { search: { dbType: 'tsvector', expression } }
        }
      }
    }) as unknown as Record<string, ResourceModel>;

  const schema = (rendered?: string) =>
    `model Post {\n  id Int @id\n${
      rendered
        ? `  search Unsupported("tsvector")? @default(dbgenerated("${rendered}"))\n`
        : ''
    }}\n`;

  /** The schema of the project, and the one `prisma db pull` reads from the database. */
  const setup = (declared?: string, inDatabase = declared) => {
    fs.writeFileSync(path.join(dir, 'schema.prisma'), schema(declared));
    runProcessOutput.mockResolvedValue({
      code: 0,
      stdout: schema(inDatabase),
      stderr: ''
    });
  };

  const recorded = () =>
    fs
      .readdirSync(migrations)
      .filter((name) => name.endsWith('_generated_columns'));
  const sqlOf = (name: string) =>
    fs.readFileSync(path.join(migrations, name, 'migration.sql'), 'utf8');
  const migration = (name: string, sql: string) => {
    fs.mkdirSync(path.join(migrations, name), { recursive: true });
    fs.writeFileSync(path.join(migrations, name, 'migration.sql'), sql);
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-generated-'));
    migrations = path.join(dir, 'migrations');
    fs.mkdirSync(migrations);
    configOverrides.DATABASE_SCHEMA_PATH = path.join(dir, 'schema.prisma');
    configOverrides.DATABASE_MIGRATIONS_DIR_PATH = migrations;
    runProcess.mockReset().mockResolvedValue(0);
    runProcessOutput.mockReset();
    jest.spyOn(console, 'log').mockImplementation();
    error = jest.spyOn(console, 'error').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete configOverrides.DATABASE_SCHEMA_PATH;
    delete configOverrides.DATABASE_MIGRATIONS_DIR_PATH;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('does nothing for models without a generated column', async () => {
    setup();

    await expect(
      recordGeneratedColumns({
        Post: { name: 'Post', config: {} } as unknown as ResourceModel
      })
    ).resolves.toBe(0);

    expect(recorded()).toEqual([]);
    expect(runProcess).not.toHaveBeenCalled();
    expect(runProcessOutput).not.toHaveBeenCalled();
  });

  test('records the declared columns and their indexes in a migration, and applies it', async () => {
    setup('rendered');
    migration('20260101000000_init', 'CREATE TABLE "Post" ();');

    await expect(recordGeneratedColumns(models())).resolves.toBe(0);

    const [name] = recorded();
    expect(name).toMatch(/^\d{14}_generated_columns$/);
    const sql = sqlOf(name);
    expect(sql.startsWith(`${GENERATED_COLUMNS_MARKER}\n`)).toBe(true);
    expect(sql.split('\n').filter((line) => !line.startsWith('--'))).toEqual([
      COLUMN(),
      INDEX,
      ''
    ]);
    expect(runProcess).toHaveBeenCalledWith('prisma', ['migrate', 'deploy']);
    // The migration Prisma creates next is named after a later second
    expect(
      new Date().toISOString().replace(/\D/g, '').slice(0, 14) >
        name.slice(0, 14)
    ).toBe(true);
  });

  test('leaves a column the schema does not declare yet to the SQL migrations', async () => {
    setup();

    await expect(recordGeneratedColumns(models())).resolves.toBe(0);

    expect(recorded()).toEqual([]);
    expect(runProcess).not.toHaveBeenCalled();
  });

  test('writes nothing once a migration records the columns', async () => {
    setup('rendered');
    migration(
      '20260102000000_generated_columns',
      `${GENERATED_COLUMNS_MARKER}\n-- comment\n${COLUMN()}\n${INDEX}\n`
    );
    migration('20260103000000_later', 'ALTER TABLE "Post" ADD COLUMN "a" INT;');

    await expect(recordGeneratedColumns(models())).resolves.toBe(0);

    expect(recorded()).toEqual(['20260102000000_generated_columns']);
    expect(runProcess).not.toHaveBeenCalled();
  });

  test('records a changed column again, compared with the last migration recording it', async () => {
    setup('rendered');
    migration(
      '20260102000000_generated_columns',
      `${GENERATED_COLUMNS_MARKER}\n${COLUMN('old')}\n${INDEX}\n`
    );
    migration(
      '20260104000000_generated_columns',
      `${GENERATED_COLUMNS_MARKER}\n${COLUMN('older')}\n${INDEX}\n`
    );

    await expect(recordGeneratedColumns(models('older'))).resolves.toBe(0);
    expect(recorded()).toHaveLength(2);

    await expect(recordGeneratedColumns(models())).resolves.toBe(0);

    const names = recorded();
    expect(names).toHaveLength(3);
    expect(sqlOf(names[2])).toContain(
      `ALTER TABLE "Post" DROP COLUMN IF EXISTS "search";\n${COLUMN()}\n${INDEX}\n`
    );
  });

  test('removes a migration that cannot be applied, and exits with the code of Prisma', async () => {
    setup('rendered');
    runProcess.mockResolvedValue(3);

    await expect(recordGeneratedColumns(models())).resolves.toBe(3);

    expect(recorded()).toEqual([]);
    expect(error.mock.calls[0][0]).toMatch(
      /^The migration \d{14}_generated_columns could not be applied and was removed/
    );
  });

  test('marks a migration that cannot be applied as rolled back, so the next one is not refused', async () => {
    setup('rendered');
    runProcess.mockResolvedValue(3);
    // Prisma still has the migration while it resolves it
    let resolved: string[] = [];
    runProcessOutput.mockImplementation(async () => {
      resolved = recorded();
      return { code: 0, stdout: '', stderr: '' };
    });

    await expect(recordGeneratedColumns(models())).resolves.toBe(3);

    expect(resolved).toHaveLength(1);
    expect(runProcessOutput).toHaveBeenCalledWith('prisma', [
      'migrate',
      'resolve',
      '--rolled-back',
      resolved[0]
    ]);
    expect(recorded()).toEqual([]);
  });

  test('removes a migration Prisma cannot mark as rolled back', async () => {
    setup('rendered');
    runProcess.mockResolvedValue(3);
    runProcessOutput.mockRejectedValue(new Error('spawn prisma ENOENT'));

    await expect(recordGeneratedColumns(models())).resolves.toBe(3);

    expect(recorded()).toEqual([]);
  });

  test('fails on a schema declaring a column otherwise than the database has it', async () => {
    setup('rendered', 'rendered again');
    migration(
      '20260102000000_generated_columns',
      `${GENERATED_COLUMNS_MARKER}\n${COLUMN()}\n${INDEX}\n`
    );

    await expect(recordGeneratedColumns(models())).resolves.toBe(1);

    expect(error).toHaveBeenCalledWith(
      'The Prisma schema is out of date with the generated column "Post"."search" of the database: run ' +
        '"weaver migrate", then "weaver generate", and create the migration again.'
    );
  });

  test('fails on a schema not declaring a column the database has', async () => {
    setup(undefined, 'rendered');

    await expect(recordGeneratedColumns(models())).resolves.toBe(1);

    expect(recorded()).toEqual([]);
    expect(error.mock.calls[0][0]).toContain('"Post"."search"');
  });

  test('takes the schema as it is when the database cannot be read', async () => {
    setup('rendered');
    runProcessOutput.mockResolvedValue({
      code: 1,
      stdout: '',
      stderr: 'P1001'
    });
    migration(
      '20260102000000_generated_columns',
      `${GENERATED_COLUMNS_MARKER}\n${COLUMN()}\n${INDEX}\n`
    );

    await expect(recordGeneratedColumns(models())).resolves.toBe(0);
  });
});

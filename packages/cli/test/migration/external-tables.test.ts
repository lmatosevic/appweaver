import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { configOverrides } from '@appweaver/common';
// fkill is ESM only, and the tests never kill a process
jest.mock('fkill', () => ({ __esModule: true, default: jest.fn() }));
// Jest loads the TypeScript client itself
jest.mock('../../utils', () => ({
  ...jest.requireActual('../../utils'),
  registerTypeScriptLoader: async () => {}
}));

import {
  EXTERNAL_TABLES_CONFIG,
  externalTablesConfig,
  withExternalTables
} from '../../migration/external-tables';

// Inside the repository, so the config resolves the Prisma packages
const root = process.cwd();
const dir = path.join(root, 'temp', `external-tables-${process.pid}`);
// Its JS entry run by Node, since the .bin shim of Windows is a .cmd file execFileSync cannot run
const prisma = path.join(root, 'node_modules', 'prisma', 'build', 'index.js');

const SCHEMA =
  'datasource db {\n  provider = "sqlite"\n}\n\nmodel Post {\n  id    Int    @id @default(autoincrement())\n  title String\n}\n';
const FTS = 'Post_fts_0123abcd';

describe('external-tables', () => {
  const run = jest.fn(async (configArgs: string[]) => {
    const config = configArgs[1];
    return config ? fs.readFileSync(config, 'utf8') : '';
  });

  beforeEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    process.chdir(dir);
    run.mockClear();
    configOverrides.DATABASE_TYPE = 'sqlite';
    configOverrides.DATABASE_URL = 'file:./dev.db';
    configOverrides.DATABASE_CLIENT_OUTPUT_DIR_PATH = path.relative(
      dir,
      path.join(root, 'packages', 'data', 'prisma', 'client')
    );
    fs.writeFileSync(path.join(dir, 'schema.prisma'), SCHEMA);
    fs.writeFileSync(
      path.join(dir, 'prisma.config.ts'),
      "export default { schema: './schema.prisma', datasource: { url: 'file:./dev.db' } };\n"
    );
  });

  afterEach(() => {
    process.chdir(root);
    fs.rmSync(dir, { recursive: true, force: true });
    delete configOverrides.DATABASE_TYPE;
    delete configOverrides.DATABASE_URL;
    delete configOverrides.DATABASE_CLIENT_OUTPUT_DIR_PATH;
  });

  /** Creates the database of the schema, with an FTS5 index of the posts like the one of the application. */
  const createDatabase = (fts = true) => {
    const db = new DatabaseSync(path.join(dir, 'dev.db'));
    db.exec(
      'CREATE TABLE "Post" ("id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "title" TEXT NOT NULL)'
    );
    if (fts) {
      db.exec(
        `CREATE VIRTUAL TABLE "${FTS}" USING fts5("title", content='Post', content_rowid='id')`
      );
    }
    db.close();
  };

  describe('withExternalTables', () => {
    test('leaves the tables of the full-text indexes of SQLite out of the diff of Prisma', async () => {
      createDatabase();
      const diff = (configArgs: string[]) =>
        execFileSync(
          process.execPath,
          [
            prisma,
            'migrate',
            'diff',
            ...configArgs,
            '--from-config-datasource',
            '--to-schema',
            'schema.prisma',
            '--script'
          ],
          {
            cwd: dir,
            encoding: 'utf8',
            stdio: 'pipe',
            // Its detached update check would keep the directory busy, which Windows then cannot remove
            env: { ...process.env, CHECKPOINT_DISABLE: '1' }
          }
        );

      expect(diff([])).toContain(`DROP TABLE "${FTS}"`);
      const sql = await withExternalTables('migration check', async (args) =>
        diff(args)
      );

      expect(sql).not.toContain('DROP TABLE');
      expect(fs.existsSync(path.join(dir, EXTERNAL_TABLES_CONFIG))).toBe(false);
    }, 60_000);

    test('runs the command with the config of the project without a full-text table', async () => {
      createDatabase(false);

      await expect(withExternalTables('migration new', run)).resolves.toBe('');
      expect(run).toHaveBeenCalledWith([]);
    });

    test('neither creates a database nor writes a config without one', async () => {
      await withExternalTables('migration new', run);

      expect(run).toHaveBeenCalledWith([]);
      expect(fs.existsSync(path.join(dir, 'dev.db'))).toBe(false);
    });

    test('runs the command without a Prisma config', async () => {
      createDatabase();
      fs.rmSync(path.join(dir, 'prisma.config.ts'));

      await withExternalTables('migration new', run);

      expect(run).toHaveBeenCalledWith([]);
    });

    test('leaves out the tables and enums given, with the ones of the full-text indexes', async () => {
      createDatabase();

      const config = await withExternalTables('migration check', run, {
        tables: ['orders'],
        enums: ['OrderStatus']
      });

      expect(config).toContain('"orders"]');
      expect(config).toContain(`"${FTS}"`);
      expect(config).toContain('...["OrderStatus"]');
    });

    test('leaves out the enums given without a table', async () => {
      createDatabase(false);

      const config = await withExternalTables('migration check', run, {
        tables: [],
        enums: ['OrderStatus']
      });

      expect(config).toContain('const tables: string[] = [];');
      expect(config).toContain('...["OrderStatus"]');
    });

    test('removes the config when the command fails', async () => {
      createDatabase();

      await expect(
        withExternalTables('migration new', async () => {
          throw new Error('failed');
        })
      ).rejects.toThrow('failed');
      expect(fs.existsSync(path.join(dir, EXTERNAL_TABLES_CONFIG))).toBe(false);
    });
  });

  describe('externalTablesConfig', () => {
    test('adds the tables to the external tables of the project config', () => {
      const config = externalTablesConfig('/app/prisma.config.mts', [
        'Post_fts_0123abcd',
        'Post_fts_0123abcd_data'
      ]);

      expect(config).toContain(`import config from "./prisma.config.mts";`);
      expect(config).toContain(
        `const tables: string[] = ["Post_fts_0123abcd","Post_fts_0123abcd_data"];`
      );
      expect(config).toContain(
        'external: [...((config as any).tables?.external ?? []), ...tables]'
      );
      expect(config).not.toContain('enums');
    });

    test('adds the enums to the external enums of the project config', () => {
      const config = externalTablesConfig(
        '/app/prisma.config.ts',
        ['public.orders'],
        ['public.OrderStatus']
      );

      expect(config).toContain(
        'external: [...((config as any).enums?.external ?? []), ...["public.OrderStatus"]]'
      );
    });
  });
});

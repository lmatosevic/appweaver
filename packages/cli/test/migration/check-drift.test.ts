import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { configOverrides, DatabaseType } from '@appweaver/common';

const loadModels = jest.fn();
const runProcessOutput = jest.fn();
const validateRelations = jest.fn();
const buildPrismaSchema = jest.fn();
const withExternalTables = jest.fn();

// fkill is ESM only, and the tests never kill a process
jest.mock('fkill', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('../../utils', () => ({
  ...jest.requireActual('../../utils'),
  loadModels: (...args: any[]) => loadModels(...args),
  runProcessOutput: (...args: any[]) => runProcessOutput(...args),
  seriesInDatabase: () => true,
  // Jest loads the TypeScript client itself
  registerTypeScriptLoader: async () => {}
}));
// The generators load prettier, which is ESM only
jest.mock('../../generate', () => ({
  buildPrismaSchema: (...args: any[]) => buildPrismaSchema(...args),
  validateRelations: (...args: any[]) => validateRelations(...args)
}));
jest.mock('../../migration/external-tables', () => ({
  ...jest.requireActual('../../migration/external-tables'),
  withExternalTables: (...args: any[]) => withExternalTables(...args)
}));
jest.mock('../../migrate/plan-migrations', () => ({
  planMigrations: jest.fn()
}));

import { checkDrift, unknownObjects } from '../../migration/check-drift';
import { ModelLoadError } from '../../utils';

// Inside the repository, so the config resolves the Prisma packages
const root = process.cwd();
const dir = path.join(root, 'temp', `check-drift-${process.pid}`);
// Its JS entry run by Node, since the .bin shim of Windows is a .cmd file
const prisma = path.join(root, 'node_modules', 'prisma', 'build', 'index.js');

const SCHEMA =
  'datasource db {\n  provider = "sqlite"\n}\n\nmodel Post {\n  id    Int    @id @default(autoincrement())\n  title String\n\n  @@map("posts")\n}\n';

describe('check-drift', () => {
  let log: jest.SpyInstance;
  let error: jest.SpyInstance;

  const logged = () => log.mock.calls.flat().join('\n');
  const failed = () => error.mock.calls.flat().join('\n');
  const diff = (code: number, stdout = '', stderr = '') =>
    runProcessOutput.mockResolvedValueOnce({ code, stdout, stderr });

  beforeEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    process.chdir(dir);
    configOverrides.DATABASE_TYPE = 'sqlite';
    configOverrides.DATABASE_URL = 'file:./dev.db';
    configOverrides.DATABASE_MANAGED = false;
    configOverrides.DATABASE_SCHEMA_PATH = 'schema.prisma';
    fs.writeFileSync(path.join(dir, 'schema.prisma'), SCHEMA);

    loadModels.mockReset().mockResolvedValue({ models: {}, modules: [] });
    validateRelations.mockReset().mockReturnValue([]);
    buildPrismaSchema.mockReset().mockReturnValue(SCHEMA);
    runProcessOutput.mockReset().mockResolvedValue({
      code: 0,
      stdout: '',
      stderr: ''
    });
    // Tells a diff leaving tables out from one of the whole database by its config
    withExternalTables
      .mockReset()
      .mockImplementation((_, run, extra) =>
        run(extra ? ['--config', JSON.stringify(extra)] : [])
      );
    log = jest.spyOn(console, 'log').mockImplementation();
    error = jest.spyOn(console, 'error').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.chdir(root);
    fs.rmSync(dir, { recursive: true, force: true });
    for (const key of Object.keys(configOverrides)) {
      delete configOverrides[key];
    }
  });

  describe('checkDrift', () => {
    test('passes a database matching the models', async () => {
      await expect(checkDrift()).resolves.toBe(0);

      expect(logged()).toBe(
        'The database matches the models of the application.'
      );
      expect(runProcessOutput).toHaveBeenCalledTimes(1);
      expect(runProcessOutput.mock.calls[0][1].slice(0, 3)).toEqual([
        'migrate',
        'diff',
        '--from-config-datasource'
      ]);
    });

    test('leaves out the tables and enums the application has no model of', async () => {
      configOverrides.DATABASE_TYPE = 'postgresql';
      configOverrides.DATABASE_URL = 'postgresql://u:p@localhost/shop';
      diff(
        2,
        'DROP TABLE "public"."orders";\nDROP TABLE "billing"."invoices";\nDROP TYPE "public"."OrderStatus";\n'
      );
      diff(0);

      await expect(checkDrift()).resolves.toBe(0);

      expect(runProcessOutput.mock.calls[1][1].slice(2, 4)).toEqual([
        '--config',
        JSON.stringify({
          tables: ['public.orders', 'billing.invoices'],
          enums: ['public.OrderStatus']
        })
      ]);
      expect(logged()).toBe(
        'The database matches the models of the application.\n' +
          'It also holds tables the application has no model of: public.orders, billing.invoices.'
      );
    });

    test('qualifies the tables with the schema of the connection', async () => {
      configOverrides.DATABASE_TYPE = 'postgresql';
      configOverrides.DATABASE_URL =
        'postgresql://u:p@localhost/shop?schema=crm';
      diff(2, 'DROP TABLE "orders";\n');
      diff(0);

      await checkDrift();

      expect(runProcessOutput.mock.calls[1][1][3]).toBe(
        JSON.stringify({ tables: ['crm.orders'], enums: [] })
      );
    });

    test('reports a table of the models differing from the database', async () => {
      diff(
        2,
        'DROP TABLE "orders";\nALTER TABLE "posts" ADD COLUMN "title" TEXT;\n'
      );
      diff(2, 'ALTER TABLE "posts" ADD COLUMN "title" TEXT;\n');

      await expect(checkDrift({ prune: true })).resolves.toBe(1);

      expect(loadModels).toHaveBeenCalledWith(expect.any(String), true);
      const output = logged();
      expect(output).toContain(
        'The database does not match the models of the application, which expect:'
      );
      expect(output).toContain('ALTER TABLE "posts" ADD COLUMN "title" TEXT;');
      expect(output).not.toContain('DROP TABLE "orders"');
      expect(output).toContain('The application managing the database');
    });

    test('compares once when the database holds nothing beyond the models', async () => {
      diff(2, 'ALTER TABLE "posts" ADD COLUMN "title" TEXT;\n');

      await expect(checkDrift()).resolves.toBe(1);

      expect(runProcessOutput).toHaveBeenCalledTimes(1);
    });

    test('tells of a schema file out of date with the models', async () => {
      fs.writeFileSync(path.join(dir, 'schema.prisma'), 'model Old {\n}');

      await expect(checkDrift()).resolves.toBe(0);

      expect(logged()).toContain('update it with "weaver generate"');
    });

    test('fails when the database cannot be compared', async () => {
      diff(1, '', "P1001: Can't reach database server");

      await expect(checkDrift()).resolves.toBe(2);

      expect(failed()).toBe("P1001: Can't reach database server");
    });

    test('fails on the relation errors of the models', async () => {
      validateRelations.mockReturnValue(['Post.author has no model']);

      await expect(checkDrift()).resolves.toBe(2);

      expect(failed()).toBe('Post.author has no model');
      expect(runProcessOutput).not.toHaveBeenCalled();
    });

    test('fails on a model file that cannot be loaded, rethrowing any other error', async () => {
      loadModels.mockRejectedValueOnce(
        new ModelLoadError('Cannot load the model files post.model.ts')
      );
      await expect(checkDrift()).resolves.toBe(2);
      expect(failed()).toContain('post.model.ts');

      const unexpected = new Error('out of memory');
      loadModels.mockRejectedValueOnce(unexpected);
      await expect(checkDrift()).rejects.toBe(unexpected);
    });

    describe('with the schema read from the database', () => {
      beforeEach(() => {
        configOverrides.DATABASE_SCHEMA_SOURCE = 'database';
      });

      test('passes a schema matching the database, without loading a model', async () => {
        await expect(checkDrift()).resolves.toBe(0);

        expect(logged()).toBe('The Prisma schema matches the database.');
        expect(loadModels).not.toHaveBeenCalled();
        expect(withExternalTables).not.toHaveBeenCalled();
      });

      test('asks to read a changed database again', async () => {
        diff(2, 'ALTER TABLE "posts" DROP COLUMN "subtitle";\n');

        await expect(checkDrift()).resolves.toBe(1);

        const output = logged();
        expect(output).toContain(
          'The database changed since its Prisma schema was read'
        );
        expect(output).toContain('ALTER TABLE "posts" DROP COLUMN "subtitle";');
        expect(output).toContain('Read the schema again with: weaver generate');
      });

      test('fails without a schema file, and when the database cannot be compared', async () => {
        diff(1, 'Error', 'P1001');
        await expect(checkDrift()).resolves.toBe(2);
        expect(failed()).toBe('Error\nP1001');

        fs.rmSync(path.join(dir, 'schema.prisma'));
        await expect(checkDrift()).resolves.toBe(2);
        expect(failed()).toContain(
          'The Prisma schema schema.prisma does not exist, read it from the database with "weaver generate".'
        );
      });
    });

    describe('on a SQLite database', () => {
      /** Creates the database of another application: the posts, with the tables this one has no model of. */
      const createDatabase = (posts: string) => {
        const db = new DatabaseSync(path.join(dir, 'dev.db'));
        db.exec(posts);
        db.exec(
          'CREATE TABLE "orders" ("id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "total" REAL NOT NULL)'
        );
        db.exec(
          'CREATE TABLE "order_items" ("id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "orderId" INTEGER NOT NULL, ' +
            'CONSTRAINT "order_items_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders" ("id"))'
        );
        db.close();
      };

      beforeEach(() => {
        configOverrides.DATABASE_CLIENT_OUTPUT_DIR_PATH = path.relative(
          dir,
          path.join(root, 'packages', 'data', 'prisma', 'client')
        );
        fs.writeFileSync(
          path.join(dir, 'prisma.config.ts'),
          "export default { schema: './schema.prisma', datasource: { url: 'file:./dev.db' } };\n"
        );
        withExternalTables.mockImplementation(
          jest.requireActual('../../migration/external-tables')
            .withExternalTables
        );
        runProcessOutput.mockImplementation(async (_, args: string[]) => {
          const result = spawnSync(
            process.execPath,
            [prisma, ...args.map((arg) => arg.replace(/^"|"$/g, ''))],
            {
              cwd: dir,
              encoding: 'utf8',
              // Its detached update check would keep the directory busy, which Windows then cannot remove
              env: { ...process.env, CHECKPOINT_DISABLE: '1' }
            }
          );
          return {
            code: result.status ?? 99,
            stdout: result.stdout,
            stderr: result.stderr
          };
        });
      });

      test('matches the tables of the models, whatever else the database holds', async () => {
        createDatabase(
          'CREATE TABLE "posts" ("id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "title" TEXT NOT NULL)'
        );

        await expect(checkDrift()).resolves.toBe(0);

        expect(failed()).toBe('');
        expect(logged()).toBe(
          'The database matches the models of the application.\n' +
            'It also holds tables the application has no model of: order_items, orders.'
        );
      }, 120_000);

      test('reports a table of the models the database changed', async () => {
        createDatabase(
          'CREATE TABLE "posts" ("id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "headline" TEXT NOT NULL)'
        );

        await expect(checkDrift()).resolves.toBe(1);

        const output = logged();
        expect(output).toContain('"title" TEXT NOT NULL');
        expect(output).not.toContain('"orders"');
      }, 120_000);

      test('compares the schema read from the database with it', async () => {
        configOverrides.DATABASE_SCHEMA_SOURCE = 'database';
        createDatabase(
          'CREATE TABLE "posts" ("id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "title" TEXT NOT NULL)'
        );

        await expect(checkDrift()).resolves.toBe(1);
        expect(logged()).toContain('DROP TABLE "orders"');

        fs.writeFileSync(
          path.join(dir, 'schema.prisma'),
          SCHEMA +
            '\nmodel orders {\n  id          Int           @id @default(autoincrement())\n  total       Float\n  order_items order_items[]\n}\n' +
            '\nmodel order_items {\n  id      Int    @id @default(autoincrement())\n  orderId Int\n  orders  orders @relation(fields: [orderId], references: [id], onDelete: NoAction, onUpdate: NoAction)\n}\n'
        );
        log.mockClear();
        await expect(checkDrift()).resolves.toBe(0);
        expect(logged()).toBe('The Prisma schema matches the database.');
      }, 120_000);
    });
  });

  describe('unknownObjects', () => {
    const schema =
      'model Post {\n  id Int @id\n\n  @@map("posts")\n}\n\nmodel Tag {\n  id Int @id\n}\n\nenum Role {\n  ADMIN\n}\n';

    test('names the tables of SQLite and MySQL without a schema', () => {
      const sql =
        '-- DropTable\nPRAGMA foreign_keys=off;\nDROP TABLE "orders";\nPRAGMA foreign_keys=on;\n' +
        'DROP TABLE "posts";\nDROP TABLE "Tag";\nDROP TABLE "orders";\n';

      expect(unknownObjects(sql, schema, DatabaseType.Sqlite)).toEqual({
        tables: ['orders'],
        enums: []
      });
      expect(
        unknownObjects(
          'DROP TABLE `order_items`;\nDROP TABLE `tag`;\n',
          schema,
          DatabaseType.MySQL
        )
      ).toEqual({ tables: ['order_items'], enums: [] });
    });

    test('qualifies the tables and enums of PostgreSQL', () => {
      const sql =
        'DROP TABLE "public"."orders";\nDROP TABLE "audit"."entries";\nDROP TABLE "invoices";\n' +
        'DROP TABLE "public"."posts";\nDROP TYPE "public"."OrderStatus";\nDROP TYPE "Role";\n';

      expect(unknownObjects(sql, schema, DatabaseType.PostgreSQL)).toEqual({
        tables: ['public.orders', 'audit.entries', 'public.invoices'],
        enums: ['public.OrderStatus']
      });
      expect(
        unknownObjects(
          'DROP TABLE "invoices";\n',
          schema,
          DatabaseType.PostgreSQL,
          'crm'
        ).tables
      ).toEqual(['crm.invoices']);
    });

    test('qualifies the tables of SQL Server', () => {
      expect(
        unknownObjects(
          'DROP TABLE [dbo].[orders];\nDROP TABLE [posts];\nDROP TABLE IF EXISTS [sales].[order items];\n',
          schema,
          DatabaseType.SQLServer
        ).tables
      ).toEqual(['dbo.orders', 'sales.order items']);
    });

    test('finds nothing in a script dropping no table', () => {
      expect(
        unknownObjects(
          'ALTER TABLE "posts" ADD COLUMN "title" TEXT;\n-- DROP TABLE "orders";\n',
          schema,
          DatabaseType.PostgreSQL
        )
      ).toEqual({ tables: [], enums: [] });
    });
  });
});

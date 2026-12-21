import fs from 'node:fs';
import path from 'node:path';
import {
  CONFIG,
  ConfigurationError,
  configOverrides,
  Database,
  DatabaseType,
  ErrorCode
} from '@appweaver/common';
import { define } from '@appweaver/core';
import { context } from '@appweaver/core/internal';
import { resetContext } from '@appweaver/testing';
import { PrismaDatabase } from '../../database/prisma-database';
import { fullTextDialect } from '../../search/full-text-dialect';
import {
  FullTextService,
  isFullTextSearch,
  isTruncatedTextSearch
} from '../../search/full-text-service';
import { fullTextTables } from '../../search/full-text-tables';
import { rawClientDir } from '../support/raw-client';

// Inside the repository, so a generated client resolves the Prisma runtime
const dir = path.join(process.cwd(), 'temp', `fts-${process.pid}`);

const TABLES: Record<string, string> = {
  [DatabaseType.Sqlite]:
    'CREATE TABLE %table ("id" INTEGER PRIMARY KEY, "title" TEXT, "body" TEXT, "slug" TEXT)',
  [DatabaseType.PostgreSQL]:
    'CREATE TABLE %table ("id" SERIAL PRIMARY KEY, "title" TEXT, "body" TEXT, "slug" TEXT)',
  [DatabaseType.MySQL]:
    'CREATE TABLE %table (`id` INT AUTO_INCREMENT PRIMARY KEY, `title` VARCHAR(255), `body` TEXT, `slug` VARCHAR(255)) ENGINE=InnoDB',
  [DatabaseType.SQLServer]:
    'CREATE TABLE %table ([id] INT IDENTITY PRIMARY KEY, [title] NVARCHAR(255), [body] NVARCHAR(MAX), [slug] NVARCHAR(255))'
};

const QUOTES: Record<string, (name: string) => string> = {
  [DatabaseType.MySQL]: (name) => `\`${name}\``,
  [DatabaseType.SQLServer]: (name) => `[${name}]`
};

/** Declares the model of the test, its service searching the fields given. */
function declareModel(
  table: string,
  textSearch: unknown,
  name: string = 'Article',
  id?: Record<string, unknown>
): void {
  context.resource.models.set(name, {
    name,
    config: {
      name,
      tableName: table,
      id,
      scalars: {
        title: { type: 'string' },
        body: { type: 'string', required: false },
        slug: { type: 'string' },
        tags: { type: 'string', array: true },
        views: { type: 'int' }
      }
    }
  } as any);
  context.resource.services.set(
    name,
    class {
      static [CONFIG] = { modelName: name, textSearch };
    } as any
  );
}

/**
 * Runs the full-text search on a database: SQLite always, the others when their URL is set
 * (`FULLTEXT_TEST_POSTGRES_URL`, `FULLTEXT_TEST_MYSQL_URL`, `FULLTEXT_TEST_SQLSERVER_URL`, a SQL Server with the
 * full-text search installed).
 */
function testFullText(type: DatabaseType, url: string | undefined): void {
  (url ? describe : describe.skip)(`FullTextService on ${type}`, () => {
    const table = `FtsArticle${process.pid}`;
    const quote = QUOTES[type] ?? ((name: string) => `"${name}"`);
    let db: PrismaDatabase;
    let service: FullTextService;

    const execute = (sql: string) => db.client<any>().$executeRawUnsafe(sql);
    const insert = (title: string, body: string | null = null) =>
      execute(
        `INSERT INTO ${quote(table)} (${quote('title')}, ${quote('body')}, ${quote('slug')}) VALUES ` +
          `('${title}', ${body === null ? 'NULL' : `'${body}'`}, '${title.toLowerCase().replace(/ /g, '-')}')`
      );
    const indexes = async () =>
      (
        (await db.client<any>().$queryRaw(
          fullTextDialect(type).listIndexes({
            name: 'Article',
            table,
            fields: []
          })
        )) as { name: string }[]
      ).map(({ name }) => name);
    // SQL Server populates its index in the background
    // Waits until the index of SQL Server has no population running and no tracked change left, so a search sees
    // every row: a search polling until a match would stop at the rows indexed so far
    const indexed = async () => {
      for (let attempt = 0; attempt < 240; attempt++) {
        const [state] = (await db
          .client<any>()
          .$queryRawUnsafe(
            `SELECT CAST(OBJECTPROPERTYEX(OBJECT_ID('${table}'), 'TableFulltextPopulateStatus') AS int) AS populating, ` +
              `CAST(OBJECTPROPERTYEX(OBJECT_ID('${table}'), 'TableFulltextPendingChanges') AS int) AS pending`
          )) as { populating: number | null; pending: number | null }[];
        if (!Number(state.populating) && !Number(state.pending)) {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    };
    const search = async (text: string) => {
      if (type === DatabaseType.SQLServer) {
        await indexed();
      }
      return (await service.match('Article', text))?.map(Number);
    };

    beforeAll(async () => {
      configOverrides.DATABASE_TYPE = type;
      configOverrides.DATABASE_URL = url!;
      configOverrides.DATABASE_CLIENT_OUTPUT_DIR_PATH = path.relative(
        process.cwd(),
        rawClientDir(dir, type)
      );
      resetContext();
      db = new PrismaDatabase();
      define(db, Database);
      if (type === DatabaseType.SQLServer) {
        await execute(
          `IF OBJECT_ID('${table}') IS NOT NULL AND EXISTS (SELECT 1 FROM sys.fulltext_indexes WHERE object_id = OBJECT_ID('${table}')) DROP FULLTEXT INDEX ON [${table}]`
        );
      }
      await execute(`DROP TABLE IF EXISTS ${quote(table)}`);
      await execute(TABLES[type].replace('%table', quote(table)));
      await insert('Walking the Velebit trail', 'Five days along the coast');
      await insert('Island hopping', 'Ferries from Split to Vis');
      await insert(
        'Velebit in winter',
        'Snow on the Velebit ridge, the trail closed'
      );
      declareModel(table, { mode: 'fts', fields: ['title', 'body'] });
      service = new FullTextService();
    }, 120_000);

    afterAll(async () => {
      if (type === DatabaseType.Sqlite) {
        for (const name of await indexes()) {
          for (const statement of fullTextDialect(type).drop(
            { name: 'Article', table, fields: [] },
            name
          )) {
            await execute(statement);
          }
        }
      }
      if (type === DatabaseType.SQLServer) {
        await execute(`DROP FULLTEXT INDEX ON [${table}]`).catch(() => {});
      }
      await execute(`DROP TABLE IF EXISTS ${quote(table)}`);
      await db.disconnect();
      delete configOverrides.DATABASE_TYPE;
      delete configOverrides.DATABASE_URL;
      delete configOverrides.DATABASE_CLIENT_OUTPUT_DIR_PATH;
      delete configOverrides.RESOURCE_TEXT_SEARCH_MAX_MATCHES;
    });

    test('creates the index once, filling it with the stored records', async () => {
      await expect(service.setup()).resolves.toEqual(['Article']);
      const created = await indexes();
      expect(created).toHaveLength(1);

      await expect(service.setup()).resolves.toEqual([]);
      expect(await indexes()).toEqual(created);

      expect(await search('coast')).toEqual([1]);
    }, 60_000);

    test('matches every word as a prefix, the most relevant first', async () => {
      expect((await search('velebit'))?.sort()).toEqual([1, 3]);
      expect(await search('VELEB trail snow')).toEqual([3]);
      expect(await search('ferries split')).toEqual([2]);
      expect(await search('ferries velebit')).toEqual([]);
      // The relevance of MySQL counts the words of the whole table, too few here
      const mostRelevant = (await search('velebit'))?.[0];
      expect(type === DatabaseType.MySQL || mostRelevant === 3).toBe(true);
    }, 30_000);

    test('ignores the syntax of the database in the text', async () => {
      await expect(service.match('Article', '"*:() & | !')).resolves.toBe(
        undefined
      );
      expect(await search('"ferries" + (split)*')).toEqual([2]);
    });

    test('follows the inserts, updates and deletes', async () => {
      await insert('Lighthouse weekend');
      expect(await search('lighthouse')).toEqual([4]);

      await execute(
        `UPDATE ${quote(table)} SET ${quote('title')} = 'Harbour weekend' WHERE ${quote('id')} = 4`
      );
      expect(await search('harbour')).toEqual([4]);
      expect(await search('lighthouse')).toEqual([]);

      await execute(`DELETE FROM ${quote(table)} WHERE ${quote('id')} = 4`);
      expect(await search('harbour')).toEqual([]);
    }, 30_000);

    test('keeps the most relevant matches of resource.textSearchMaxMatches', async () => {
      configOverrides.RESOURCE_TEXT_SEARCH_MAX_MATCHES = 1;
      try {
        expect(await search('velebit')).toHaveLength(1);
        // SQL Server populated its index for the search above
        const cut = await service.filter('Article', 'velebit');
        expect(isTruncatedTextSearch(cut)).toBe(true);
        configOverrides.RESOURCE_TEXT_SEARCH_MAX_MATCHES = 2;
        const kept = await service.filter('Article', 'coast');
        expect(isTruncatedTextSearch(kept)).toBe(false);
      } finally {
        delete configOverrides.RESOURCE_TEXT_SEARCH_MAX_MATCHES;
      }
    });

    test('builds the condition of the matched ids', async () => {
      await expect(service.filter('Article', 'ferries')).resolves.toEqual({
        id: { in: [expect.anything()] }
      });
      await expect(service.filter('Article', '!')).resolves.toEqual({});
      await expect(service.filter('Other', 'ferries')).resolves.toEqual({});
    });

    test('replaces the index of changed fields', async () => {
      const before = await indexes();
      declareModel(table, {
        mode: 'fts',
        fields: ['title', 'body', 'slug']
      });
      service = new FullTextService();

      await expect(service.setup()).resolves.toEqual(['Article']);
      const after = await indexes();
      expect(after).toHaveLength(1);
      expect(after).not.toEqual(before);
      expect(await search('hopping ferries')).toEqual([2]);
    }, 60_000);
  });
}

testFullText(DatabaseType.Sqlite, `file:${path.join(dir, 'fts.db')}`);

describe('FullTextService on SQLite', () => {
  const table = 'FtsNote';
  let db: PrismaDatabase;
  let service: FullTextService;

  const execute = (sql: string) => db.client<any>().$executeRawUnsafe(sql);
  const query = (sql: string) =>
    db.client<any>().$queryRawUnsafe(sql) as Promise<any[]>;
  const insert = (id: string, title: string) =>
    execute(
      `INSERT INTO "${table}" ("id", "title", "slug") VALUES ('${id}', '${title}', '${id}')`
    );

  beforeAll(async () => {
    configOverrides.DATABASE_TYPE = DatabaseType.Sqlite;
    configOverrides.DATABASE_URL = `file:${path.join(dir, 'fts-keys.db')}`;
    configOverrides.DATABASE_CLIENT_OUTPUT_DIR_PATH = path.relative(
      process.cwd(),
      rawClientDir(dir, DatabaseType.Sqlite)
    );
    resetContext();
    db = new PrismaDatabase();
    define(db, Database);
    await execute(
      `CREATE TABLE "${table}" ("id" TEXT NOT NULL PRIMARY KEY, "title" TEXT, "body" TEXT, "slug" TEXT)`
    );
    await insert('a', 'Walking the Velebit trail');
    await insert('b', 'Island hopping');
    await insert('c', 'Velebit in winter');
    declareModel(table, { mode: 'fts', fields: ['title'] }, 'Article', {
      type: 'string'
    });
    service = new FullTextService();
    await service.setup();
  }, 60_000);

  afterAll(async () => {
    await db.disconnect();
    delete configOverrides.DATABASE_TYPE;
    delete configOverrides.DATABASE_URL;
    delete configOverrides.DATABASE_CLIENT_OUTPUT_DIR_PATH;
  });

  test('keys the index of a string id by the id, the rowid not being stable', async () => {
    await execute(`DELETE FROM "${table}" WHERE "id" = 'a'`);
    await execute('VACUUM');
    await insert('d', 'Velebit in spring');

    expect((await service.match('Article', 'velebit'))?.sort()).toEqual([
      'c',
      'd'
    ]);
    await execute(`UPDATE "${table}" SET "title" = 'Harbour' WHERE "id" = 'c'`);
    expect(await service.match('Article', 'velebit')).toEqual(['d']);
    expect(await service.match('Article', 'harbour')).toEqual(['c']);
  });

  test('sets up the index again once a table redefinition dropped its triggers', async () => {
    // A Prisma migration redefining a table of SQLite copies its rows, renumbering their rowids, and drops its
    // triggers with the table
    await execute(
      `CREATE TABLE "new_${table}" ("id" TEXT NOT NULL PRIMARY KEY, "title" TEXT, "body" TEXT, "slug" TEXT)`
    );
    await execute(
      `INSERT INTO "new_${table}" ("id", "title", "body", "slug") SELECT "id", "title", "body", "slug" FROM "${table}"`
    );
    await execute(`DROP TABLE "${table}"`);
    await execute(`ALTER TABLE "new_${table}" RENAME TO "${table}"`);
    service = new FullTextService();

    await expect(service.setup()).resolves.toEqual(['Article']);
    expect(await service.match('Article', 'harbour')).toEqual(['c']);
    await insert('e', 'Velebit by night');
    expect((await service.match('Article', 'velebit'))?.sort()).toEqual([
      'd',
      'e'
    ]);
    await expect(service.setup()).resolves.toEqual([]);
  });

  test('only checks the index of a database another application manages', async () => {
    const stringId = { type: 'string' };
    configOverrides.DATABASE_MANAGED = false;
    try {
      await expect(service.setup()).resolves.toEqual([]);

      declareModel(
        table,
        { mode: 'fts', fields: ['title', 'slug'] },
        'Article',
        stringId
      );
      await expect(new FullTextService().setup()).rejects.toThrow(
        'The full-text index of Article is not up to date, and the application does not manage its database'
      );
    } finally {
      delete configOverrides.DATABASE_MANAGED;
      declareModel(
        table,
        { mode: 'fts', fields: ['title'] },
        'Article',
        stringId
      );
    }
    await expect(service.setup()).resolves.toEqual([]);
  });

  test('lists the tables of the indexes Prisma leaves alone', async () => {
    const name = fullTextDialect(DatabaseType.Sqlite).indexName({
      name: 'Article',
      table,
      fields: ['title'],
      stringId: true
    });
    const tables = await fullTextTables(db.client<any>(), DatabaseType.Sqlite);

    expect(tables).toContain(name);
    expect(tables).toContain(`${name}_keys`);
    expect(tables).toContain(`${name}_data`);
    expect(tables).not.toContain(table);
    expect(
      (await query(`SELECT name FROM sqlite_master WHERE type = 'table'`))
        .map(({ name }) => name)
        .filter((name) => !tables.includes(name))
    ).toEqual([table]);
    await expect(
      fullTextTables(db.client<any>(), DatabaseType.PostgreSQL)
    ).resolves.toEqual([]);
  });
});

testFullText(DatabaseType.PostgreSQL, process.env.FULLTEXT_TEST_POSTGRES_URL);
testFullText(DatabaseType.MySQL, process.env.FULLTEXT_TEST_MYSQL_URL);
testFullText(DatabaseType.SQLServer, process.env.FULLTEXT_TEST_SQLSERVER_URL);

beforeAll(() => {
  fs.mkdirSync(dir, { recursive: true });
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('full-text-service', () => {
  describe('isFullTextSearch', () => {
    test('tells the full-text mode from a filter or a function', () => {
      expect(isFullTextSearch({ mode: 'fts', fields: ['title'] })).toBe(true);
      expect(isFullTextSearch({ title: { contains: '{input}' } })).toBe(false);
      expect(isFullTextSearch(() => ({}))).toBe(false);
      expect(isFullTextSearch(undefined)).toBe(false);
    });
  });

  describe('FullTextService', () => {
    const stubDatabase = (error?: Error) => {
      const client = {
        $queryRaw: jest.fn(async () => {
          if (error) {
            throw error;
          }
          return [];
        }),
        $executeRawUnsafe: jest.fn(async () => 0)
      };
      define(
        {
          client: () => client,
          transaction: (fn: (tx: unknown) => unknown) => fn(client)
        },
        Database
      );
      return client;
    };

    beforeEach(() => {
      configOverrides.DATABASE_TYPE = DatabaseType.Sqlite;
      resetContext();
    });

    afterEach(() => {
      delete configOverrides.DATABASE_TYPE;
    });

    test('lists the models of the services with the full-text mode', () => {
      stubDatabase();
      declareModel('Article', { mode: 'fts', fields: ['title'] });
      declareModel('Note', { title: { contains: '{input}' } }, 'Note');

      expect(new FullTextService().models()).toEqual([
        {
          name: 'Article',
          table: 'Article',
          fields: ['title'],
          language: undefined,
          stringId: false
        }
      ]);
    });

    test('rejects a field that is not a text field of the model', async () => {
      stubDatabase();
      for (const fields of [['views'], ['tags'], ['missing'], []]) {
        declareModel('Article', { mode: 'fts', fields });
        const error = await new FullTextService().setup().catch((e) => e);
        expect(error).toBeInstanceOf(ConfigurationError);
        expect(error.code).toBe(ErrorCode.ConfigurationInvalid);
      }
    });

    test('fails the start without the privileges to create an index', async () => {
      stubDatabase(Object.assign(new Error('denied'), { code: '42501' }));
      declareModel('Article', { mode: 'fts', fields: ['title'] });

      await expect(new FullTextService().onInit()).rejects.toThrow(
        /lacks the privileges/
      );
    });

    test('fails the start on a missing index of a database another application manages', async () => {
      const client = stubDatabase();
      declareModel('Article', { mode: 'fts', fields: ['title'] });
      configOverrides.DATABASE_MANAGED = false;

      try {
        await expect(new FullTextService().onInit()).rejects.toMatchObject({
          code: ErrorCode.ConfigurationInvalid,
          message: expect.stringContaining('database.managed is false')
        });
        expect(client.$executeRawUnsafe).not.toHaveBeenCalled();
      } finally {
        delete configOverrides.DATABASE_MANAGED;
      }
    });

    test('sets up the index again on the next search after a failure', async () => {
      const client = stubDatabase(new Error('unreachable'));
      declareModel('Article', { mode: 'fts', fields: ['title'] });
      const service = new FullTextService();

      await expect(service.onInit()).resolves.toBeUndefined();
      await expect(service.match('Article', 'velebit')).rejects.toThrow(
        'unreachable'
      );
      expect(client.$queryRaw).toHaveBeenCalledTimes(2);
    });

    test('sets up nothing without a model', async () => {
      const client = stubDatabase();
      await new FullTextService().onInit();
      expect(client.$queryRaw).not.toHaveBeenCalled();
    });
  });
});

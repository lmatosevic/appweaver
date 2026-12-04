import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  configOverrides,
  Database,
  DatabaseType,
  Events
} from '@appweaver/common';
import { CacheService, define } from '@appweaver/core';
import { NodeEvents } from '@appweaver/core/drivers';
import { linkModels, resetContext } from '@appweaver/testing';
import { raw, sqltag } from '@prisma/client/runtime/client';
import { PrismaDatabase } from '../../../database/prisma-database';
import { createModel } from '../../../factory/create-model';
import { ResourceService } from '../../../resource/resource-service';
import {
  aggregateDialect,
  aggregateStatement,
  compileWhere,
  mapAggregateRow,
  PERIOD
} from '../../../resource/utils/aggregate-sql-util';
import { rawClientDir } from '../../support/raw-client';

const columns = new Map([
  ['id', 'Int'],
  ['name', 'String'],
  ['size', 'Int'],
  ['total', 'BigInt'],
  ['ratio', 'Float'],
  ['data', 'Json'],
  ['createdAt', 'DateTime']
]);
const sqlite = aggregateDialect(DatabaseType.Sqlite);

const compiled = (where: any, dialect = sqlite) => {
  const sql = compileWhere(where, dialect, columns);
  return sql && { sql: sql.sql, values: sql.values };
};

describe('aggregate-sql-util', () => {
  describe('aggregateDialect', () => {
    test.each([
      [DatabaseType.Sqlite, undefined, '"a""b"', '"T"'],
      [DatabaseType.PostgreSQL, 'app', '"a""b"', '"app"."T"'],
      [DatabaseType.MySQL, undefined, '`a"b`', '`T`'],
      [DatabaseType.SQLServer, undefined, '[a"b]', '[T]']
    ])('quotes the names of %s', (type, schema, name, table) => {
      const dialect = aggregateDialect(type, schema);
      expect(dialect.quote('a"b')).toBe(name);
      expect(dialect.table('T')).toBe(table);
    });
  });

  describe('compileWhere', () => {
    test('compiles no condition to true', () => {
      expect(compiled(undefined)?.sql).toBe('1=1');
      expect(compiled({})?.sql).toBe('1=1');
      expect(compiled({ AND: [] })?.sql).toBe('1=1');
      expect(compiled({ OR: [] })?.sql).toBe('1=0');
    });

    test('compiles the values and the comparisons', () => {
      expect(
        compiled({
          name: 'a',
          size: { gte: 1, lt: 5 },
          createdAt: null,
          ratio: { not: null }
        })
      ).toEqual({
        sql: '("name" = ? AND ("size" >= ? AND "size" < ?) AND "createdAt" IS NULL AND "ratio" IS NOT NULL)',
        values: ['a', 1, 5]
      });
    });

    test('compiles the lists, the negations and the patterns', () => {
      expect(
        compiled({
          OR: [{ size: { in: [1, 2] } }, { size: { notIn: [3] } }],
          NOT: [{ name: { startsWith: 'a' } }, { name: { not: 'b' } }],
          AND: { name: { contains: 'c', endsWith: 'd' } }
        })
      ).toEqual({
        sql:
          '(("size" IN (?,?) OR "size" NOT IN (?)) AND ' +
          '(NOT ("name" LIKE ?) AND NOT ("name" <> ?)) AND ' +
          '("name" LIKE ? AND "name" LIKE ?))',
        values: [1, 2, 3, 'a%', 'b', '%c%', '%d']
      });
    });

    test('compiles the empty lists, equals and a nested not', () => {
      expect(
        compiled({
          size: { in: [] },
          ratio: { notIn: [] },
          name: { equals: 'a' },
          id: { not: { in: [1] } },
          total: { equals: null, gt: undefined }
        })?.sql
      ).toBe(
        '(1=0 AND 1=1 AND "name" = ? AND NOT ("id" IN (?)) AND "total" IS NULL)'
      );
    });

    test('keeps a Date as a value', () => {
      const date = new Date();
      expect(compiled({ createdAt: date })?.values).toEqual([date]);
    });

    test('binds the dates of a DateTime column as dates', () => {
      expect(
        compiled({
          createdAt: {
            gte: '2026-01-01T05:00:00+02:00',
            in: ['2026-01-01T00:00:00Z'],
            not: '2026-01-02T00:00:00Z'
          }
        })?.values
      ).toEqual([
        new Date('2026-01-01T03:00:00Z'),
        new Date('2026-01-01T00:00:00Z'),
        new Date('2026-01-02T00:00:00Z')
      ]);
      expect(compileWhere({ createdAt: 'soon' }, sqlite, columns)).toBe(
        undefined
      );
      expect(compileWhere({ createdAt: { lt: 1 } }, sqlite, columns)).toBe(
        undefined
      );
    });

    test('compiles the insensitive patterns of PostgreSQL', () => {
      expect(
        compiled(
          { name: { contains: 'a', mode: 'insensitive' } },
          aggregateDialect(DatabaseType.PostgreSQL)
        )?.sql
      ).toBe('"name" ILIKE ?');
      expect(compiled({ name: { contains: 'a', mode: 'default' } })?.sql).toBe(
        '"name" LIKE ?'
      );
    });

    test('lowers both sides of an insensitive equality of PostgreSQL', () => {
      expect(
        compiled(
          {
            name: { equals: 'A', mode: 'insensitive' },
            AND: [
              { name: { in: ['B', 'c'], mode: 'insensitive' } },
              { name: { not: 'D', mode: 'insensitive' } },
              { name: { not: { equals: 'E' }, mode: 'insensitive' } }
            ]
          },
          aggregateDialect(DatabaseType.PostgreSQL)
        )
      ).toEqual({
        sql:
          '(LOWER("name") = LOWER(?) AND (LOWER("name") IN (LOWER(?),LOWER(?)) AND ' +
          'LOWER("name") <> LOWER(?) AND NOT (LOWER("name") = LOWER(?))))',
        values: ['A', 'B', 'c', 'D', 'E']
      });
      expect(
        compileWhere(
          { name: { equals: 1, mode: 'insensitive' } },
          aggregateDialect(DatabaseType.PostgreSQL),
          columns
        )
      ).toBeUndefined();
    });

    test.each([
      ['a relation', { author: { is: { id: 1 } } }],
      ['a JSON column', { data: { equals: 1 } }],
      ['a list operator', { name: { has: 'a' } }],
      [
        'an insensitive mode out of PostgreSQL',
        { name: { mode: 'insensitive' } }
      ],
      ['an OR of an object', { OR: { name: 'a' } }],
      ['an in of a value', { size: { in: 1 } }],
      ['a pattern of a number', { name: { contains: 1 } }],
      ['an AND holding one', { AND: [{ author: null }] }],
      ['an OR holding one', { OR: [{ author: null }] }],
      ['a list', [{ name: 'a' }]]
    ])('leaves %s to Prisma', (_, where) => {
      expect(compileWhere(where as any, sqlite, columns)).toBeUndefined();
    });
  });

  describe('mapAggregateRow', () => {
    const operations = {
      aggregate: {
        _count: { size: true, _all: true },
        _sum: { size: true, total: true },
        _avg: { ratio: true },
        _max: { createdAt: true }
      },
      first: ['size'],
      last: ['createdAt']
    };

    test('maps the values to the types of Prisma', () => {
      expect(
        mapAggregateRow(
          {
            __n: 3n,
            count__size: 2n,
            sum__size: '7',
            sum__total: 9,
            avg__ratio: '0.5',
            max__createdAt: '2026-01-01T00:00:00.000+00:00',
            first__size: 1n,
            last__createdAt: new Date(0)
          },
          operations,
          columns
        )
      ).toEqual({
        _count: { size: 2, _all: 3 },
        _sum: { size: 7, total: 9n },
        _avg: { ratio: 0.5 },
        _max: { createdAt: new Date('2026-01-01T00:00:00.000Z') },
        _first: { size: 1 },
        _last: { createdAt: new Date(0) }
      });
    });

    test('maps a period without a record to the empty result', () => {
      expect(mapAggregateRow(undefined, operations, columns)).toEqual({
        _count: { size: 0, _all: 0 },
        _sum: { size: null, total: null },
        _avg: { ratio: null },
        _max: { createdAt: null },
        _first: { size: null },
        _last: { createdAt: null }
      });
    });
  });

  describe('aggregateStatement', () => {
    const periods = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        from: new Date(index * 1000),
        to: new Date((index + 1) * 1000)
      }));
    const operations = {
      aggregate: { _sum: { size: true } },
      first: [],
      last: []
    };

    test('aggregates the total only without periods', () => {
      const sql = aggregateStatement(
        sqlite,
        'File',
        compileWhere({}, sqlite, columns)!,
        'createdAt',
        operations,
        [],
        columns
      ).sql;
      expect(sql).not.toContain('GROUP BY');
      expect(sql).toContain('SELECT 0 AS "__b"');
    });

    test('groups the periods with a CASE of groups', () => {
      const statement = aggregateStatement(
        sqlite,
        'File',
        compileWhere({}, sqlite, columns)!,
        'createdAt',
        operations,
        periods(10),
        columns
      );
      // Groups of four periods, a start compared once
      expect(statement.sql).toContain('GROUP BY "__b" UNION ALL');
      expect(statement.values).toHaveLength(9);
    });

    test('writes the starts of the periods on SQL Server', () => {
      const mssql = aggregateDialect(DatabaseType.SQLServer);
      const statement = aggregateStatement(
        mssql,
        'File',
        compileWhere({}, mssql, columns)!,
        'createdAt',
        operations,
        periods(1000),
        columns
      );
      expect(statement.values).toHaveLength(0);
      expect(statement.sql).toContain(
        "[createdAt] < CAST('1970-01-01T00:00:01.000' AS DATETIME2)"
      );
    });

    test('names its columns apart from the fields', () => {
      const sql = aggregateStatement(
        sqlite,
        'File',
        compileWhere({}, sqlite, columns)!,
        'createdAt',
        {
          aggregate: { _sum: { b: true, n: true } },
          first: ['b'],
          last: []
        },
        periods(2),
        new Map([...columns, ['b', 'Int'], ['n', 'Int']])
      ).sql;
      expect(sql).toContain('AS "__b", "createdAt" AS "__d", "id" AS "__i"');
      expect(sql).toContain('SUM("b") AS "sum__b"');
      expect(sql).not.toMatch(/AS "[bn]"/);
    });

    test('casts the sums and averages of SQL Server', () => {
      const mssql = aggregateDialect(DatabaseType.SQLServer);
      const sql = aggregateStatement(
        mssql,
        'File',
        compileWhere({}, mssql, columns)!,
        'createdAt',
        {
          aggregate: {
            _sum: { size: true, total: true },
            _avg: { size: true }
          },
          first: [],
          last: []
        },
        [],
        columns
      ).sql;
      expect(sql).toContain('SUM(CAST([size] AS BIGINT))');
      expect(sql).toContain('SUM([total])');
      expect(sql).toContain('AVG(CAST([size] AS FLOAT))');
    });
  });

  describe('ResourceService.aggregate on SQLite', () => {
    const dir = path.join(process.cwd(), 'temp', `aggregate-${process.pid}`);
    const url = `file:${path.join(dir, 'aggregate.db')}`;
    let db: PrismaDatabase;
    let service: ResourceService<any>;
    const day = 86_400_000;
    const start = Date.UTC(2026, 0, 1);

    beforeAll(async () => {
      fs.mkdirSync(dir, { recursive: true });
      execSync(
        `npx prisma db push --schema "${path.join(__dirname, '../../../prisma/schema.prisma')}" --url "${url}"`,
        { stdio: 'ignore' }
      );
      configOverrides.DATABASE_TYPE = DatabaseType.Sqlite;
      configOverrides.DATABASE_URL = url;
      configOverrides.DATABASE_CLIENT_OUTPUT_DIR_PATH = path.relative(
        process.cwd(),
        path.join(__dirname, '../../../prisma/client')
      );
      resetContext();
      db = new PrismaDatabase();
      define(db, Database);
      define(new NodeEvents(), Events as any);
      define({ invalidateCache: async () => undefined }, CacheService);
      createModel({
        name: 'File',
        audit: { createdById: false },
        scalars: {
          name: { type: 'string' },
          title: { type: 'string' },
          sizeBytes: { type: 'int' },
          version: { type: 'int' },
          supersededAt: { type: 'dateTime' }
        }
      });
      linkModels();

      const rows = Array.from({ length: 60 }, (_, index) => ({
        name: `${'abc'[index % 3]}-${index}`,
        originalName: `${index}`,
        mimeType: 'text/plain',
        checksum: 'c',
        sizeBytes: (index * 37) % 500,
        resourceField: 'file',
        resourceName: 'Post',
        resourceId: '1',
        title: index % 4 === 0 ? null : `t${index % 5}`,
        version: index % 3,
        supersededAt:
          index % 6 === 0 ? null : new Date(start + index * 3600_000),
        createdAt: new Date(start + ((index * 7_919_000) % (10 * day)))
      }));
      await db.client<any>().file.createMany({ data: rows });
      service = new (class extends ResourceService<any> {
        constructor() {
          super('File');
        }
      })();
    }, 120_000);

    afterAll(async () => {
      await db.disconnect();
      delete configOverrides.DATABASE_TYPE;
      delete configOverrides.DATABASE_URL;
      delete configOverrides.DATABASE_CLIENT_OUTPUT_DIR_PATH;
      resetContext();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    const select = {
      sizeBytes: {
        count: true,
        sum: true,
        avg: true,
        min: true,
        max: true,
        first: true,
        last: true
      },
      version: { sum: true, first: true },
      supersededAt: { count: true, min: true, max: true, last: true }
    };

    test.each([
      [{}, {}],
      [{ sizeBytes: { _gt: 100 } }, { interval: '1d' }],
      [
        { _or: [{ title: null }, { name: { _like: 'a%' } }] },
        {
          from: new Date(start + day).toISOString(),
          to: new Date(start + 5 * day).toISOString(),
          interval: '12h'
        }
      ],
      [{ title: { _ne: 't1' }, version: { _in: [0, 2] } }, { interval: '2d' }],
      [{ _not: { version: 1 } }, { interval: '1h' }],
      [
        { name: { _contains: 'b' }, sizeBytes: { _between: [10, 400] } },
        { from: new Date(start).toISOString(), interval: '1w' }
      ],
      [
        { title: { _exists: false } },
        { to: new Date(start + 3 * day).toISOString() }
      ]
    ])(
      'answers %j %j like the aggregations of Prisma',
      async (filter, options) => {
        const request = { select, filter, dateField: 'createdAt', ...options };
        const sql = await service.aggregate(request as any);

        jest
          .spyOn(service as any, 'aggregateSql')
          .mockReturnValueOnce(undefined);
        const prisma = await service.aggregate(request as any);

        expect(sql).toEqual(prisma);
        expect(sql.total.sizeBytes?.count).toBeGreaterThan(0);
      },
      30_000
    );

    test('aggregates every period of a range in one statement', async () => {
      const statement = jest.spyOn(service as any, 'runAggregateSql');
      const periods = jest.spyOn(service as any, 'aggregatePeriods');
      const result = await service.aggregate({
        select: { sizeBytes: { count: true } },
        from: new Date(start).toISOString(),
        to: new Date(start + 10 * day).toISOString(),
        interval: '1d'
      } as any);

      expect(result.items).toHaveLength(10);
      expect(statement).toHaveBeenCalledTimes(1);
      expect(periods).not.toHaveBeenCalled();
    });
  });
});

const TABLES: Record<string, string> = {
  [DatabaseType.Sqlite]:
    'CREATE TABLE %table ("id" INTEGER PRIMARY KEY, "b" INTEGER NOT NULL, "name" TEXT NOT NULL, "createdAt" DATETIME NOT NULL)',
  [DatabaseType.PostgreSQL]:
    'CREATE TABLE %table ("id" INTEGER PRIMARY KEY, "b" INTEGER NOT NULL, "name" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL)',
  [DatabaseType.MySQL]:
    'CREATE TABLE %table (`id` INT PRIMARY KEY, `b` INT NOT NULL, `name` VARCHAR(255) NOT NULL, `createdAt` DATETIME(3) NOT NULL)',
  [DatabaseType.SQLServer]:
    'CREATE TABLE %table ([id] INT PRIMARY KEY, [b] INT NOT NULL, [name] NVARCHAR(255) NOT NULL, [createdAt] DATETIME2 NOT NULL)'
};

/**
 * Runs the aggregate statement on a database, its dates stored the way Prisma writes them: SQLite always, the others
 * when their URL is set (`AGGREGATE_TEST_POSTGRES_URL`, `AGGREGATE_TEST_MYSQL_URL`, `AGGREGATE_TEST_SQLSERVER_URL`).
 */
function testAggregateSql(type: DatabaseType, url: string | undefined): void {
  (url ? describe : describe.skip)(`aggregate statement on ${type}`, () => {
    const dir = path.join(
      process.cwd(),
      'temp',
      `aggregate-sql-${process.pid}`
    );
    const table = `AggregateRow${process.pid}`;
    const dialect = aggregateDialect(type);
    const start = Date.UTC(2026, 0, 1);
    const hour = 3_600_000;
    const names = ['Alpha', 'beta', 'GAMMA'];
    const rows = Array.from({ length: 48 }, (_, index) => ({
      id: index + 1,
      b: index % 5,
      name: names[index % 3],
      createdAt: new Date(start + index * hour)
    }));
    const columns = new Map([
      ['id', 'Int'],
      ['b', 'Int'],
      ['name', 'String'],
      ['createdAt', 'DateTime']
    ]);
    const operations = {
      aggregate: { _count: { _all: true }, _sum: { b: true } },
      first: ['b'],
      last: []
    };
    let db: PrismaDatabase;

    const run = async (
      where: any,
      periods: { from: Date; to: Date }[] = []
    ) => {
      const statement = aggregateStatement(
        dialect,
        table,
        compileWhere(where, dialect, columns)!,
        'createdAt',
        operations,
        periods,
        columns
      );
      const result = (await db.client<any>().$queryRaw(statement)) as Record<
        string,
        unknown
      >[];
      const byPeriod = new Map(result.map((row) => [Number(row[PERIOD]), row]));
      return {
        total: mapAggregateRow(byPeriod.get(-1), operations, columns),
        items: periods.map((_, index) =>
          mapAggregateRow(byPeriod.get(index), operations, columns)
        )
      };
    };
    const expected = (matched: typeof rows) => ({
      _count: { _all: matched.length },
      _sum: {
        b: matched.length ? matched.reduce((sum, row) => sum + row.b, 0) : null
      },
      _first: { b: matched[0]?.b ?? null }
    });

    beforeAll(async () => {
      fs.mkdirSync(dir, { recursive: true });
      configOverrides.DATABASE_TYPE = type;
      configOverrides.DATABASE_URL = url!;
      configOverrides.DATABASE_CLIENT_OUTPUT_DIR_PATH = path.relative(
        process.cwd(),
        rawClientDir(dir, type)
      );
      resetContext();
      db = new PrismaDatabase();
      const client = db.client<any>();
      await client.$executeRawUnsafe(
        `DROP TABLE IF EXISTS ${dialect.table(table)}`
      );
      await client.$executeRawUnsafe(
        TABLES[type].replace('%table', dialect.table(table))
      );
      for (const row of rows) {
        await client.$executeRaw(
          sqltag`INSERT INTO ${raw(dialect.table(table))} VALUES (${row.id}, ${row.b}, ${row.name}, ${row.createdAt})`
        );
      }
    }, 120_000);

    afterAll(async () => {
      await db
        .client<any>()
        .$executeRawUnsafe(`DROP TABLE IF EXISTS ${dialect.table(table)}`);
      await db.disconnect();
      delete configOverrides.DATABASE_TYPE;
      delete configOverrides.DATABASE_URL;
      delete configOverrides.DATABASE_CLIENT_OUTPUT_DIR_PATH;
      resetContext();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    test('compares the dates of a filter at their offset', async () => {
      const at = (iso: string) =>
        rows.filter((row) => row.createdAt.getTime() === Date.parse(iso));
      expect(
        (await run({ createdAt: { gte: '2026-01-01T05:00:00+02:00' } })).total
      ).toEqual(expected(rows.slice(3)));
      expect(
        (await run({ createdAt: { lt: '2026-01-01T05:00:00.000+02:00' } }))
          .total
      ).toEqual(expected(rows.slice(0, 3)));
      expect(
        (
          await run({
            OR: [
              { createdAt: '2026-01-01T03:00:00+01:00' },
              { createdAt: { in: ['2026-01-01T09:00:00-01:00'] } }
            ]
          })
        ).total
      ).toEqual(
        expected([...at('2026-01-01T02:00:00Z'), ...at('2026-01-01T10:00:00Z')])
      );
    }, 30_000);

    test('aggregates a field named like a column of the statement', async () => {
      const periods = Array.from({ length: 6 }, (_, index) => ({
        from: new Date(start + index * 8 * hour),
        to: new Date(start + (index + 1) * 8 * hour)
      }));
      const result = await run({}, periods);
      expect(result.total).toEqual(expected(rows));
      expect(result.items).toEqual(
        periods.map((_, index) =>
          expected(rows.slice(index * 8, index * 8 + 8))
        )
      );
    }, 30_000);

    test('aggregates a thousand periods with a long filter', async () => {
      const minutes = 3 * 60_000;
      const periods = Array.from({ length: 1000 }, (_, index) => ({
        from: new Date(start + index * minutes),
        to: new Date(start + (index + 1) * minutes)
      }));
      const ids = Array.from({ length: 1200 }, (_, index) => index + 1);
      const result = await run({ id: { in: ids } }, periods);
      expect(result.total).toEqual(expected(rows));
      expect(result.items[20]).toEqual(expected(rows.slice(1, 2)));
      expect(result.items[21]).toEqual(expected([]));
    }, 60_000);

    (type === DatabaseType.PostgreSQL ? test : test.skip)(
      'ignores the case of an insensitive equality',
      async () => {
        const named = (...values: string[]) =>
          rows.filter((row) => values.includes(row.name));
        expect(
          (await run({ name: { equals: 'alpha', mode: 'insensitive' } })).total
        ).toEqual(expected(named('Alpha')));
        expect(
          (
            await run({
              name: { in: ['ALPHA', 'Beta'], mode: 'insensitive' }
            })
          ).total
        ).toEqual(expected(named('Alpha', 'beta')));
        expect(
          (await run({ name: { not: 'gamma', mode: 'insensitive' } })).total
        ).toEqual(expected(named('Alpha', 'beta')));
      }
    );
  });
}

testAggregateSql(
  DatabaseType.Sqlite,
  `file:${path.join(process.cwd(), 'temp', `aggregate-sql-${process.pid}`, 'aggregate.db')}`
);
testAggregateSql(
  DatabaseType.PostgreSQL,
  process.env.AGGREGATE_TEST_POSTGRES_URL
);
testAggregateSql(DatabaseType.MySQL, process.env.AGGREGATE_TEST_MYSQL_URL);
testAggregateSql(
  DatabaseType.SQLServer,
  process.env.AGGREGATE_TEST_SQLSERVER_URL
);

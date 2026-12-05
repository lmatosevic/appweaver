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
import { PrismaDatabase } from '../../../database/prisma-database';
import { createModel } from '../../../factory/create-model';
import { ResourceService } from '../../../resource/resource-service';
import {
  aggregateDialect,
  aggregateStatement,
  compileWhere,
  mapAggregateRow
} from '../../../resource/utils/aggregate-sql-util';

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
            n: 3n,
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
      expect(sql).toContain('SELECT 0 AS "b"');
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
      expect(statement.sql).toContain('GROUP BY "b" UNION ALL');
      expect(statement.values).toHaveLength(9);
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

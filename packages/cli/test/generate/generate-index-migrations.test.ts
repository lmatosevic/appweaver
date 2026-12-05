import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseType, ResourceModel } from '@appweaver/common';
import {
  COLUMN_MIGRATION_PATH,
  declaredColumnStatements,
  INDEX_MIGRATION_PATH,
  indexedColumn,
  writeIndexMigrations
} from '../../generate/generate-index-migrations';

const model = (name: string, config: object = {}) =>
  ({ name, config: { name, ...config } }) as unknown as ResourceModel;

describe('writeIndexMigrations', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weaver-indexes-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const models = {
    User: model('User', {
      tableName: 'users',
      index: [
        'email',
        { expression: 'lower("email")', name: 'users_email_lower' }
      ],
      unique: [{ expression: 'lower("name")', where: '"deletedAt" IS NULL' }]
    }),
    Post: model('Post', {
      index: [
        { fields: ['title'], type: 'gin' },
        { expression: '"search"', type: 'gin', name: 'Post_search_idx' }
      ],
      generatedColumns: {
        search: {
          dbType: 'tsvector',
          expression: `to_tsvector('simple', "title")`
        }
      }
    }),
    Hidden: model('Hidden', {
      generateSchema: false,
      index: [{ expression: 'lower("x")' }]
    })
  };

  test('writes the generated columns and the expression indexes as repeatable SQL migrations', async () => {
    const files = await writeIndexMigrations(
      models,
      dir,
      DatabaseType.PostgreSQL
    );

    expect(files).toEqual([
      path.join(dir, COLUMN_MIGRATION_PATH),
      path.join(dir, INDEX_MIGRATION_PATH)
    ]);
    expect(fs.readFileSync(files[0], 'utf8')).toContain(
      `ALTER TABLE "Post" ADD COLUMN IF NOT EXISTS "search" tsvector GENERATED ALWAYS AS (to_tsvector('simple', "title")) STORED;`
    );
    const sql = fs.readFileSync(files[1], 'utf8');
    expect(sql).toContain(
      'CREATE INDEX IF NOT EXISTS "users_email_lower" ON "users" (lower("email"));'
    );
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS "users_[0-9a-f]{8}_idx" ON "users" \(lower\("name"\)\) WHERE "deletedAt" IS NULL;/
    );
    expect(sql).toContain(
      'CREATE INDEX IF NOT EXISTS "Post_search_idx" ON "Post" USING gin ("search");'
    );
    expect(sql).not.toContain('"x"');
  });

  test('drops the indexes no model needs, then removes the files', async () => {
    const files = await writeIndexMigrations(
      { User: models.User },
      dir,
      DatabaseType.Sqlite
    );

    expect(await writeIndexMigrations({}, dir, DatabaseType.Sqlite)).toEqual(
      files
    );
    expect(fs.readFileSync(files[0], 'utf8')).toMatch(
      /^-- .*\nDROP INDEX IF EXISTS "users_email_lower";\nDROP INDEX IF EXISTS "users_[0-9a-f]{8}_idx";\n$/
    );
    expect(await writeIndexMigrations({}, dir, DatabaseType.Sqlite)).toEqual(
      []
    );
    expect(fs.existsSync(files[0])).toBe(false);
  });

  test('keeps the files of unchanged models as they are', async () => {
    const files = await writeIndexMigrations(
      models,
      dir,
      DatabaseType.PostgreSQL
    );
    const before = files.map((file) => fs.readFileSync(file, 'utf8'));

    await writeIndexMigrations(models, dir, DatabaseType.PostgreSQL);

    expect(files.map((file) => fs.readFileSync(file, 'utf8'))).toEqual(before);
    expect(before[1]).not.toContain('DROP');
  });

  test('creates again the indexes and the columns of a changed definition', async () => {
    const [columnsFile, indexesFile] = await writeIndexMigrations(
      models,
      dir,
      DatabaseType.PostgreSQL
    );
    const before = fs.readFileSync(indexesFile, 'utf8');
    const changed = {
      User: model('User', {
        tableName: 'users',
        index: [
          {
            expression: 'lower("email")',
            name: 'users_email_lower',
            where: '"enabled"'
          }
        ],
        unique: [
          {
            expression: 'lower("name")',
            where: '"deletedAt" IS NULL AND "enabled"'
          }
        ]
      }),
      Post: model('Post', {
        index: [
          { expression: '"search"', type: 'gin', name: 'Post_search_idx' }
        ],
        generatedColumns: {
          search: {
            dbType: 'tsvector',
            expression: `to_tsvector('english', "title")`
          }
        }
      })
    };

    await writeIndexMigrations(changed, dir, DatabaseType.PostgreSQL);

    expect(fs.readFileSync(columnsFile, 'utf8')).toContain(
      'ALTER TABLE "Post" DROP COLUMN IF EXISTS "search";\n' +
        `ALTER TABLE "Post" ADD COLUMN IF NOT EXISTS "search" tsvector GENERATED ALWAYS AS (to_tsvector('english', "title")) STORED;`
    );
    const sql = fs.readFileSync(indexesFile, 'utf8');
    const renamed = /"users_[0-9a-f]{8}_idx"/.exec(before)![0];
    // A changed index under its name is dropped, a changed generated name creates another one
    expect(sql).toContain(
      'DROP INDEX IF EXISTS "users_email_lower";\n' +
        `DROP INDEX IF EXISTS ${renamed};`
    );
    expect(sql).toContain(
      'CREATE INDEX IF NOT EXISTS "users_email_lower" ON "users" (lower("email")) WHERE "enabled";'
    );
    expect(sql.match(/"users_[0-9a-f]{8}_idx"/g)).toHaveLength(2);
    expect(sql).not.toContain('DROP INDEX IF EXISTS "Post_search_idx"');
    // The column added again dropped its index, so the indexes are applied again
    expect(sql.split('\n')[1]).toMatch(/^-- columns [0-9a-f]{8}$/);
    expect(sql.split('\n')[1]).not.toBe(before.split('\n')[1]);
  });

  test('refuses an expression index on MySQL and a generated column out of PostgreSQL', async () => {
    await expect(
      writeIndexMigrations({ User: models.User }, dir, DatabaseType.MySQL)
    ).rejects.toThrow('need PostgreSQL or SQLite, not mysql');
    await expect(
      writeIndexMigrations({ Post: models.Post }, dir, DatabaseType.Sqlite)
    ).rejects.toThrow('generated columns of the models need PostgreSQL');
  });
});

describe('declaredColumnStatements', () => {
  const post = (expression: string, index = 'Post_search_idx') => ({
    Post: model('Post', {
      index: [
        { expression: '"search"', type: 'gin', name: index },
        { expression: 'lower("title")', name: 'Post_title_lower_idx' },
        { expression: '"summary"', name: 'Post_summary_idx' }
      ],
      generatedColumns: {
        search: { dbType: 'tsvector', expression },
        summary: { dbType: 'text', expression: 'left("body", 100)' }
      }
    }),
    Hidden: model('Hidden', {
      generateSchema: false,
      generatedColumns: { search: { dbType: 'tsvector', expression: 'x' } }
    })
  });
  const declared = { Post: { search: 'rendered' }, Hidden: { search: 'x' } };
  const column = (expression: string) =>
    `ALTER TABLE "Post" ADD COLUMN IF NOT EXISTS "search" tsvector GENERATED ALWAYS AS (${expression}) STORED;`;
  const index = (name = 'Post_search_idx') =>
    `CREATE INDEX IF NOT EXISTS "${name}" ON "Post" USING gin ("search");`;

  test('adds the declared columns and their indexes, leaving the others to the SQL migrations', () => {
    expect(declaredColumnStatements(post('a'), declared)).toEqual([
      column('a'),
      index()
    ]);
    expect(declaredColumnStatements(post('a'), {})).toEqual([]);
  });

  test('has nothing to record once the previous migration holds the statements', () => {
    expect(
      declaredColumnStatements(post('a'), declared, [column('a'), index()])
    ).toEqual([]);
  });

  test('drops a changed column before it is added again, with its indexes', () => {
    expect(
      declaredColumnStatements(post('b'), declared, [column('a'), index()])
    ).toEqual([
      'ALTER TABLE "Post" DROP COLUMN IF EXISTS "search";',
      column('b'),
      index()
    ]);
  });

  test('drops an index no longer generated', () => {
    expect(
      declaredColumnStatements(post('a', 'Post_fts_idx'), declared, [
        column('a'),
        index()
      ])
    ).toEqual([
      column('a'),
      'DROP INDEX IF EXISTS "Post_search_idx";',
      index('Post_fts_idx')
    ]);
  });

  test('records nothing for a column removed from the models, which Prisma drops', () => {
    const models = { Post: model('Post') };

    expect(declaredColumnStatements(models, declared, [column('a')])).toEqual(
      []
    );
  });
});

describe('indexedColumn', () => {
  test('names the column of an index on a column alone', () => {
    expect(indexedColumn({ expression: ' "search" ' })).toBe('search');
    expect(indexedColumn({ expression: 'lower("search")' })).toBeUndefined();
  });
});

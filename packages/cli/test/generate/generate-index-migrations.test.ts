import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseType, ResourceModel } from '@appweaver/common';
import {
  COLUMN_MIGRATION_PATH,
  INDEX_MIGRATION_PATH,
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

  test('removes the files once no model needs them', async () => {
    const files = await writeIndexMigrations(
      { User: models.User },
      dir,
      DatabaseType.Sqlite
    );

    expect(await writeIndexMigrations({}, dir, DatabaseType.Sqlite)).toEqual(
      []
    );
    expect(fs.existsSync(files[0])).toBe(false);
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

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  configOverrides,
  RESOURCE_AUTH,
  RESOURCE_MODEL_TYPE,
  RESOURCE_TYPE,
  ResourceModel,
  ResourceModelConfig
} from '@appweaver/common';

const runProcess = jest.fn<Promise<number>, any[]>();

let databaseType: string | undefined;

// The config is frozen at import time, so the database type is swapped through a
// getter instead of by mutating it
jest.mock('@appweaver/common', () => {
  const actual = jest.requireActual('@appweaver/common');
  Object.defineProperty(actual.configOverrides, 'DATABASE_TYPE', {
    get: () => databaseType,
    enumerable: true
  });
  return actual;
});

// Only the process spawning is stubbed, the path helpers stay real. The utils
// barrel is mocked directly to keep `fkill` (ESM only) out of the test runtime.
jest.mock('../../utils', () => {
  const pathUtil = jest.requireActual('../../utils/path-util');
  return {
    ensureDirExists: pathUtil.ensureDirExists,
    relativePathFrom: pathUtil.relativePathFrom,
    runProcess: (...args: any[]) => runProcess(...args)
  };
});

import {
  buildPrismaSchema,
  generatePrismaSchema,
  introspectPrismaSchema,
  validateRelations
} from '../../generate/generate-prisma-schema';
import { createModel } from '@appweaver/data';
import { resetContext } from '@appweaver/testing';

/** Creates a minimal resource model as produced by `createModel`. */
function model(
  name: string,
  config: Omit<Partial<ResourceModelConfig>, 'name'>,
  auth: boolean = false
): ResourceModel {
  return {
    name,
    config: { name, ...config },
    [RESOURCE_TYPE]: RESOURCE_MODEL_TYPE,
    [RESOURCE_AUTH]: auth
  } as unknown as ResourceModel;
}

describe('generate-schema', () => {
  let tempDir: string;
  let originalCwd: string;
  const schemaPath = './database/schema.prisma';
  const clientPath = './database/client';

  const generate = async (
    models: Record<string, ResourceModel>
  ): Promise<{ status: number; schema: string }> => {
    const status = await generatePrismaSchema(
      models,
      schemaPath,
      clientPath,
      true
    );
    const schemaFile = path.join(tempDir, schemaPath);
    return {
      status,
      schema: fs.existsSync(schemaFile)
        ? fs.readFileSync(schemaFile, 'utf8')
        : ''
    };
  };

  beforeEach(() => {
    originalCwd = process.cwd();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-schema-'));
    process.chdir(tempDir);
    databaseType = undefined;
    runProcess.mockReset();
    runProcess.mockResolvedValue(0);
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    process.chdir(originalCwd);
    fs.rmSync(tempDir, { recursive: true, force: true });
    jest.restoreAllMocks();
    delete configOverrides.DATABASE_CLIENT_MODULE;
  });

  describe('introspectPrismaSchema', () => {
    const schemaFile = () => path.join(tempDir, schemaPath);
    const commands = () => runProcess.mock.calls.map(([, args]) => args);

    test('creates the schema file, reads the database into it and generates the client', async () => {
      let pulledInto = '';
      runProcess.mockImplementation(async (_, args: string[]) => {
        if (args[0] === 'db') {
          pulledInto = fs.readFileSync(schemaFile(), 'utf8');
        }
        return 0;
      });

      await expect(
        introspectPrismaSchema(schemaPath, clientPath, true)
      ).resolves.toBe(0);

      expect(commands()).toEqual([['db', 'pull'], ['generate']]);
      expect(runProcess.mock.calls[0][2]).toEqual({ quiet: true });
      expect(pulledInto).not.toContain('Please do not edit');
      expect(pulledInto).toContain('datasource db {');
      expect(pulledInto).toContain('output   = "./client"');
      expect(pulledInto).not.toContain('model ');
      expect(console.log).toHaveBeenCalledWith(
        `Prisma schema read from the database to ${path.normalize('database/schema.prisma')}`
      );
    });

    test('reads the database into the schema file already there', async () => {
      fs.mkdirSync(path.dirname(schemaFile()), { recursive: true });
      fs.writeFileSync(schemaFile(), '// renamed models', 'utf8');

      await expect(
        introspectPrismaSchema(schemaPath, clientPath)
      ).resolves.toBe(0);

      expect(fs.readFileSync(schemaFile(), 'utf8')).toBe('// renamed models');
      expect(runProcess.mock.calls[0][2]).toEqual({ quiet: false });
    });

    test('only validates the schema when a module provides the client', async () => {
      configOverrides.DATABASE_CLIENT_MODULE = '@acme/legacy/client';

      await expect(
        introspectPrismaSchema(schemaPath, clientPath, true)
      ).resolves.toBe(0);

      expect(commands()).toEqual([['db', 'pull'], ['validate']]);
      expect(console.log).toHaveBeenCalledWith(
        expect.stringContaining(
          ', the Prisma client is the one of @acme/legacy/client'
        )
      );
    });

    test('fails when the database cannot be read, generating no client', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => {});
      runProcess.mockResolvedValue(1);

      await expect(
        introspectPrismaSchema(schemaPath, clientPath, true)
      ).resolves.toBe(1);

      expect(commands()).toEqual([['db', 'pull']]);
      expect(error).toHaveBeenCalledWith(
        'Reading the Prisma schema from the database failed. Start with --verbose flag to see error details.'
      );
    });

    test('fails when the client cannot be generated', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => {});
      runProcess.mockImplementation(async (_, args: string[]) =>
        args[0] === 'generate' ? 1 : 0
      );

      await expect(
        introspectPrismaSchema(schemaPath, clientPath)
      ).resolves.toBe(1);

      expect(error).toHaveBeenCalledWith('Prisma client generation failed.');
    });
  });

  describe('generateSchema', () => {
    test('writes the schema file and runs the Prisma generator', async () => {
      const { status, schema } = await generate({
        Post: model('Post', { scalars: { title: { type: 'string' } } })
      });

      expect(status).toBe(0);
      expect(runProcess).toHaveBeenCalledWith('prisma', ['generate'], {
        quiet: true
      });
      expect(schema).toContain('model Post {');
    });

    test('only validates the schema when a module provides the client', async () => {
      configOverrides.DATABASE_CLIENT_MODULE = '@acme/domain/client';

      const { status, schema } = await generate({ Post: model('Post', {}) });

      expect(status).toBe(0);
      expect(schema).toContain('model Post {');
      expect(runProcess).toHaveBeenCalledWith('prisma', ['validate'], {
        quiet: true
      });
      expect(console.log).toHaveBeenCalledWith(
        expect.stringContaining(
          ', the Prisma client is the one of @acme/domain/client'
        )
      );
    });

    test('creates the schema directory when it does not exist', async () => {
      await generate({ Post: model('Post', {}) });

      expect(fs.existsSync(path.join(tempDir, 'database'))).toBe(true);
    });

    test('adds the datasource and the client generator blocks', async () => {
      const { schema } = await generate({ Post: model('Post', {}) });

      expect(schema).toContain('datasource db {');
      expect(schema).toContain('provider = "sqlite"');
      expect(schema).toContain('generator client {');
      expect(schema).toContain('provider = "prisma-client"');
      expect(schema).toContain('output   = "./client"');
    });

    test('adds an auto increment integer id by default', async () => {
      const { schema } = await generate({ Post: model('Post', {}) });

      expect(schema).toMatch(/id\s+Int\s+@id @default\(autoincrement\(\)\)/);
    });

    test('supports a string id with a uuid generator', async () => {
      const { schema } = await generate({
        Post: model('Post', { id: { type: 'string' } })
      });

      expect(schema).toMatch(/id\s+String\s+@id @default\(uuid\(\)\)/);
    });

    test.each([
      ['uuid()', 'uuid\\(\\)'],
      ['uuid(7)', 'uuid\\(7\\)'],
      ['cuid()', 'cuid\\(\\)'],
      ['cuid(2)', 'cuid\\(2\\)'],
      ['nanoid()', 'nanoid\\(\\)']
    ] as const)(
      'emits the %s string id generator',
      async (generator, pattern) => {
        const { schema } = await generate({
          Post: model('Post', { id: { type: 'string', generator } })
        });

        expect(schema).toMatch(
          new RegExp(`id\\s+String\\s+@id @default\\(${pattern}\\)`)
        );
      }
    );

    test('infers a string id from a string generator alone', async () => {
      const { schema } = await generate({
        Post: model('Post', { id: { generator: 'cuid()' } })
      });

      expect(schema).toMatch(/id\s+String\s+@id @default\(cuid\(\)\)/);
    });

    test('supports a big integer id', async () => {
      const { schema } = await generate({
        Post: model('Post', { id: { type: 'bigInt' } })
      });

      expect(schema).toMatch(/id\s+BigInt\s+@id @default\(autoincrement\(\)\)/);
    });

    test('maps scalar types and the optional modifier', async () => {
      const { schema } = await generate({
        Post: model('Post', {
          scalars: {
            title: { type: 'string' },
            views: { type: 'int', required: false },
            rating: { type: 'float' },
            enabled: { type: 'boolean' },
            publishedAt: { type: 'dateTime', required: false }
          }
        })
      });

      expect(schema).toMatch(/title\s+String\b/);
      expect(schema).toMatch(/views\s+Int\?/);
      expect(schema).toMatch(/rating\s+Float\b/);
      expect(schema).toMatch(/enabled\s+Boolean\b/);
      expect(schema).toMatch(/publishedAt\s+DateTime\?/);
    });

    test('marks unique scalars', async () => {
      const { schema } = await generate({
        Post: model('Post', {
          scalars: { slug: { type: 'string', unique: true } }
        })
      });

      expect(schema).toMatch(/slug\s+String\s+@unique/);
    });

    test('renders scalar defaults by type', async () => {
      const { schema } = await generate({
        Post: model('Post', {
          scalars: {
            title: { type: 'string', default: 'Untitled' },
            views: { type: 'int', default: 0 },
            enabled: { type: 'boolean', default: true },
            tags: { type: 'string', array: true, default: ['a', 'b'] }
          }
        })
      });

      expect(schema).toContain('@default("Untitled")');
      expect(schema).toContain('@default(0)');
      expect(schema).toContain('@default(true)');
      expect(schema).toContain('@default(["a", "b"])');
    });

    test('quotes a JSON default as an SQL literal on SQLite', async () => {
      databaseType = 'sqlite';
      const { schema } = await generate({
        Report: model('Report', {
          scalars: {
            totals: { type: 'json', default: {} },
            labels: { type: 'json', default: { note: 'it\'s \\ "ok"' } },
            raw: { type: 'json', default: [1, 2] }
          }
        })
      });

      expect(schema).toContain(`totals Json @default(dbgenerated("'{}'"))`);
      expect(schema).toContain(
        `labels Json @default(dbgenerated("'{\\"note\\":\\"it''s \\\\\\\\ \\\\\\"ok\\\\\\"\\"}'"))`
      );
      expect(schema).toContain(`raw    Json @default(dbgenerated("'[1,2]'"))`);
    });

    test('keeps a JSON default as a string on the other databases', async () => {
      databaseType = 'postgresql';
      const { schema } = await generate({
        Report: model('Report', {
          scalars: { totals: { type: 'json', default: { a: 1 } } }
        })
      });

      expect(schema).toContain('@default("{\\"a\\":1}")');
    });

    test('supports default generators and database expressions', async () => {
      const { schema } = await generate({
        Post: model('Post', {
          scalars: {
            uid: { type: 'string', defaultGenerator: 'uuid()' },
            createdOn: {
              type: 'dateTime',
              defaultExpression: 'CURRENT_TIMESTAMP'
            }
          }
        })
      });

      expect(schema).toContain('@default(uuid())');
      expect(schema).toContain('@default(dbgenerated("CURRENT_TIMESTAMP"))');
    });

    test('generates an enum type for enum scalars', async () => {
      const { schema } = await generate({
        Post: model('Post', {
          scalars: {
            status: {
              type: 'enum',
              values: ['draft', 'published'],
              default: 'draft'
            }
          }
        })
      });

      expect(schema).toMatch(/status\s+PostStatus/);
      expect(schema).toContain('enum PostStatus {');
      expect(schema).toContain('  draft');
      expect(schema).toContain('  published');
    });

    test.each([
      ['uuid()', '@db.Uuid'],
      ['uuid(7)', '@db.Uuid'],
      ['cuid()', '@db.VarChar(25)'],
      ['cuid(2)', '@db.VarChar(24)'],
      ['nanoid()', '@db.VarChar(21)']
    ] as const)(
      'sizes a PostgreSQL string id after its %s generator',
      async (generator, nativeType) => {
        databaseType = 'postgresql';

        const { schema } = await generate({
          Post: model('Post', { id: { type: 'string', generator } })
        });

        expect(schema).toContain(`@id @default(${generator}) ${nativeType}`);
      }
    );

    test('maps the uuid id to the native type of each database', async () => {
      const uuidModel = {
        Post: model('Post', { id: { type: 'string', generator: 'uuid()' } })
      };

      databaseType = 'mysql';
      expect((await generate(uuidModel)).schema).toContain('@db.Char(36)');

      databaseType = 'sqlserver';
      expect((await generate(uuidModel)).schema).toContain(
        '@db.UniqueIdentifier'
      );
    });

    test('leaves a generated string id untyped on SQLite', async () => {
      const { schema } = await generate({
        Post: model('Post', { id: { type: 'string', generator: 'cuid()' } })
      });

      expect(schema).toMatch(/id\s+String\s+@id @default\(cuid\(\)\)$/m);
      expect(schema).not.toContain('@db.');
    });

    test('keeps an auto increment id free of a native type', async () => {
      databaseType = 'postgresql';

      const { schema } = await generate({ Post: model('Post', {}) });

      expect(schema).toMatch(/id\s+Int\s+@id @default\(autoincrement\(\)\)$/m);
    });

    test('sizes a generated scalar after its generator', async () => {
      databaseType = 'postgresql';

      const { schema } = await generate({
        Post: model('Post', {
          scalars: {
            uid: { type: 'string', defaultGenerator: 'uuid()' },
            token: { type: 'string', defaultGenerator: 'nanoid()' }
          }
        })
      });

      expect(schema).toMatch(/uid\s+String\s+@default\(uuid\(\)\) @db\.Uuid/);
      expect(schema).toMatch(
        /token\s+String\s+@default\(nanoid\(\)\) @db\.VarChar\(21\)/
      );
    });

    test('prefers the generator width over an explicit maxLength', async () => {
      databaseType = 'postgresql';

      const { schema } = await generate({
        Post: model('Post', {
          scalars: {
            uid: { type: 'string', defaultGenerator: 'uuid()', maxLength: 255 }
          }
        })
      });

      expect(schema).toContain('@db.Uuid');
      expect(schema).not.toContain('@db.VarChar(255)');
    });

    test('keeps the maxLength column for scalars without a generator', async () => {
      databaseType = 'postgresql';

      const { schema } = await generate({
        Post: model('Post', {
          scalars: { title: { type: 'string', maxLength: 120 } }
        })
      });

      expect(schema).toContain('@db.VarChar(120)');
    });

    test.each([
      ['postgresql', 20_000, '@db.VarChar(20000)'],
      ['mysql', 16_383, '@db.VarChar(16383)'],
      ['mysql', 20_000, '@db.MediumText'],
      ['sqlserver', 4_000, '@db.NVarChar(4000)'],
      ['sqlserver', 4_001, '@db.NVarChar(Max)']
    ] as const)(
      'stores a %s string of %d characters as %s',
      async (database, maxLength, nativeType) => {
        databaseType = database;

        const { schema } = await generate({
          Post: model('Post', {
            scalars: { body: { type: 'string', maxLength } }
          })
        });

        const body = schema
          .split('\n')
          .find((line) => /^\s*body\s/.test(line))
          ?.trim()
          .split(/\s+/);
        expect(body).toEqual(['body', 'String', nativeType]);
      }
    );

    test('ignores generators that produce no string value', async () => {
      databaseType = 'postgresql';

      const { schema } = await generate({
        Post: model('Post', {
          scalars: {
            createdOn: { type: 'dateTime', defaultGenerator: 'now()' }
          }
        })
      });

      expect(schema).toMatch(/createdOn\s+DateTime\s+@default\(now\(\)\)$/m);
    });

    test('omits the VarChar attribute for SQLite', async () => {
      const { schema } = await generate({
        Post: model('Post', {
          scalars: { title: { type: 'string', maxLength: 120 } }
        })
      });

      expect(schema).not.toContain('@db.VarChar');
    });

    test('creates an owning relation with a foreign key column', async () => {
      const { schema } = await generate({
        User: model('User', {}),
        Post: model('Post', {
          relations: {
            author: { model: 'User', type: 'oneToMany', owner: true }
          }
        })
      });

      expect(schema).toContain(
        '@relation("PostAuthorUser", fields: [authorId], references: [id])'
      );
      expect(schema).toMatch(/authorId\s+Int\b/);
    });

    test('adds the referential actions to a relation', async () => {
      const { schema } = await generate({
        User: model('User', {}),
        Post: model('Post', {
          relations: {
            author: {
              model: 'User',
              type: 'oneToMany',
              owner: true,
              onDelete: 'cascade',
              onUpdate: 'cascade'
            }
          }
        })
      });

      expect(schema).toContain('onDelete: Cascade, onUpdate: Cascade');
    });

    test('adds the back reference list field on the referenced model', async () => {
      const { schema } = await generate({
        User: model('User', {}),
        Post: model('Post', {
          relations: {
            author: { model: 'User', type: 'oneToMany', owner: true }
          }
        })
      });

      const userModel = schema.slice(schema.indexOf('model User {'));
      expect(userModel).toMatch(
        /posts\s+Post\[]\s+@relation\("PostAuthorUser"/
      );
    });

    test('uses the mapped field for a bidirectional relation', async () => {
      const { schema } = await generate({
        User: model('User', {
          relations: {
            articles: { model: 'Post', type: 'oneToMany', mappedBy: 'author' }
          }
        }),
        Post: model('Post', {
          relations: {
            author: {
              model: 'User',
              type: 'oneToMany',
              owner: true,
              mappedBy: 'articles'
            }
          }
        })
      });

      // The mapped field keeps its own relation name on both sides
      const userModel = schema.slice(schema.indexOf('model User {'));
      expect(userModel).toMatch(
        /articles\s+Post\[]\s+@relation\("UserArticlesPost"\)/
      );
      expect(userModel).not.toContain('posts ');

      const postModel = schema.slice(schema.indexOf('model Post {'));
      expect(postModel).toContain(
        '@relation("UserArticlesPost", fields: [authorId], references: [id])'
      );
    });

    test('creates a one-to-one relation with a unique foreign key', async () => {
      const { schema } = await generate({
        User: model('User', {}),
        Profile: model('Profile', {
          relations: { user: { model: 'User', type: 'oneToOne', owner: true } }
        })
      });

      expect(schema).toContain(
        '@relation("ProfileUserUser", fields: [userId], references: [id])'
      );
      expect(schema).toMatch(/userId\s+Int\s+@unique/);

      // The back reference on the inverse side is a single optional field
      const userModel = schema.slice(schema.indexOf('model User {'));
      expect(userModel).toMatch(
        /profile\s+Profile\?\s+@relation\("ProfileUserUser"\)/
      );
    });

    test('uses the mapped field for a bidirectional one-to-one relation', async () => {
      const { schema } = await generate({
        User: model('User', {
          relations: {
            profile: { model: 'Profile', type: 'oneToOne', mappedBy: 'user' }
          }
        }),
        Profile: model('Profile', {
          relations: {
            user: {
              model: 'User',
              type: 'oneToOne',
              owner: true,
              mappedBy: 'profile'
            }
          }
        })
      });

      const userModel = schema.slice(
        schema.indexOf('model User {'),
        schema.indexOf('model Profile {')
      );
      expect(userModel).toMatch(
        /profile\s+Profile\?\s+@relation\("UserProfileProfile"\)/
      );

      const profileModel = schema.slice(schema.indexOf('model Profile {'));
      expect(profileModel).toContain(
        '@relation("UserProfileProfile", fields: [userId], references: [id])'
      );
      expect(profileModel).toMatch(/userId\s+Int\s+@unique/);
    });

    test('creates list fields on both sides of a many-to-many relation', async () => {
      const { schema } = await generate({
        Post: model('Post', {
          relations: { tags: { model: 'Tag', type: 'manyToMany' } }
        }),
        Tag: model('Tag', {})
      });

      const postModel = schema.slice(
        schema.indexOf('model Post {'),
        schema.indexOf('model Tag {')
      );
      expect(postModel).toMatch(/tags\s+Tag\[]\s+@relation\("PostTagsTag"\)/);

      const tagModel = schema.slice(schema.indexOf('model Tag {'));
      expect(tagModel).toMatch(/posts\s+Post\[]\s+@relation\("PostTagsTag"\)/);
    });

    test('adds the foreign key to the referenced model for a lone list side', async () => {
      const { schema } = await generate({
        User: model('User', {
          relations: { posts: { model: 'Post', type: 'oneToMany' } }
        }),
        Post: model('Post', {})
      });

      const userModel = schema.slice(
        schema.indexOf('model User {'),
        schema.indexOf('model Post {')
      );
      expect(userModel).toMatch(
        /posts\s+Post\[]\s+@relation\("UserPostsPost"\)/
      );

      const postModel = schema.slice(schema.indexOf('model Post {'));
      expect(postModel).toContain(
        '@relation("UserPostsPost", fields: [userId], references: [id])'
      );
      expect(postModel).toMatch(/userId\s+Int\?/);
    });

    test('fails when the mapped relation types mismatch', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => {});

      const { status, schema } = await generate({
        User: model('User', {
          relations: {
            posts: { model: 'Post', type: 'manyToMany', mappedBy: 'author' }
          }
        }),
        Post: model('Post', {
          relations: {
            author: {
              model: 'User',
              type: 'oneToMany',
              owner: true,
              mappedBy: 'posts'
            }
          }
        })
      });

      expect(status).toBe(2);
      expect(schema).toBe('');
      expect(runProcess).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledWith(
        "Relation type mismatch: 'User.posts' is declared as 'manyToMany' but 'Post.author' is declared as 'oneToMany'."
      );
    });

    test('fails when both mapped relation sides declare the owner', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => {});

      const { status } = await generate({
        User: model('User', {
          relations: {
            profile: {
              model: 'Profile',
              type: 'oneToOne',
              owner: true,
              mappedBy: 'user'
            }
          }
        }),
        Profile: model('Profile', {
          relations: {
            user: {
              model: 'User',
              type: 'oneToOne',
              owner: true,
              mappedBy: 'profile'
            }
          }
        })
      });

      expect(status).toBe(2);
      expect(error).toHaveBeenCalledWith(
        "Relation owner conflict: both 'User.profile' and 'Profile.user' declare 'owner: true' for the 'oneToOne' relation."
      );
    });

    test('fails when no mapped relation side declares the owner', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => {});

      const { status } = await generate({
        User: model('User', {
          relations: {
            posts: { model: 'Post', type: 'oneToMany', mappedBy: 'author' }
          }
        }),
        Post: model('Post', {
          relations: {
            author: { model: 'User', type: 'oneToMany', mappedBy: 'posts' }
          }
        })
      });

      expect(status).toBe(2);
      expect(error).toHaveBeenCalledWith(
        "Relation owner missing: neither 'User.posts' nor 'Post.author' declares 'owner: true' for the 'oneToMany' relation."
      );
    });

    test('fails when the mapped relation references another model', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => {});

      const { status } = await generate({
        Team: model('Team', {}),
        User: model('User', {
          relations: {
            posts: { model: 'Post', type: 'oneToMany', mappedBy: 'author' }
          }
        }),
        Post: model('Post', {
          relations: {
            author: {
              model: 'Team',
              type: 'oneToMany',
              owner: true,
              mappedBy: 'posts'
            }
          }
        })
      });

      expect(status).toBe(2);
      expect(error).toHaveBeenCalledWith(
        "Relation 'User.posts' is mapped by 'Post.author', which references model 'Team' instead of 'User'."
      );
    });

    test('reports a relation pair inconsistency only once', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => {});

      await generate({
        User: model('User', {
          relations: {
            posts: { model: 'Post', type: 'manyToMany', mappedBy: 'author' }
          }
        }),
        Post: model('Post', {
          relations: {
            author: {
              model: 'User',
              type: 'oneToMany',
              owner: true,
              mappedBy: 'posts'
            }
          }
        })
      });

      const mismatchErrors = error.mock.calls.filter(([message]) =>
        String(message).includes('Relation type mismatch')
      );
      expect(mismatchErrors).toHaveLength(1);
    });

    test('tolerates a mappedBy field missing on the target model', async () => {
      const { status, schema } = await generate({
        User: model('User', {}),
        Post: model('Post', {
          relations: {
            author: {
              model: 'User',
              type: 'oneToMany',
              owner: true,
              mappedBy: 'articles'
            }
          }
        })
      });

      expect(status).toBe(0);
      expect(schema).toContain('model Post {');
    });

    test('creates optional file relations with a unique foreign key', async () => {
      const { schema } = await generate({
        File: model('File', {}),
        Post: model('Post', { files: { image: {} } })
      });

      expect(schema).toContain(
        '@relation("PostImageFile", fields: [imageId], references: [id])'
      );
      expect(schema).toMatch(/imageId\s+Int\?\s+@unique/);
      expect(schema).toContain('/// Related models with file columns');
      expect(schema).toMatch(/imagePosts\s+Post\[]/);
    });

    test('creates a file list relation without a foreign key', async () => {
      const { schema } = await generate({
        File: model('File', {}),
        Post: model('Post', { files: { gallery: { array: true } } })
      });

      expect(schema).toMatch(
        /gallery\s+File\[]\s+@relation\("PostGalleryFile"\)/
      );
      expect(schema).not.toContain('galleryId');
    });

    test('adds the audit columns by default', async () => {
      const { schema } = await generate({ Post: model('Post', {}) });

      expect(schema).toContain('/// Audit columns');
      expect(schema).toContain('updatedAt DateTime @updatedAt');
      expect(schema).toContain('createdAt DateTime @default(now())');
    });

    test('omits the audit columns that are disabled', async () => {
      const { schema } = await generate({
        Post: model('Post', { audit: { updatedAt: false, createdAt: false } })
      });

      expect(schema).not.toContain('@updatedAt');
      expect(schema).not.toContain('@default(now())');
    });

    test('links the ownership columns to the auth model', async () => {
      const { schema } = await generate({
        User: model('User', {}, true),
        Post: model('Post', {})
      });

      expect(schema).toContain(
        '@relation("PostCreatedByUser", fields: [createdById], references: [id])'
      );
      expect(schema).toMatch(/createdById\s+Int\?/);

      const userModel = schema.slice(schema.indexOf('model User {'));
      expect(userModel).toContain(
        '/// Ownership models referenced with createdById column'
      );
      expect(userModel).toMatch(
        /createdPosts\s+Post\[]\s+@relation\("PostCreatedByUser"\)/
      );
    });

    test('skips the ownership columns without an auth model', async () => {
      const { schema } = await generate({ Post: model('Post', {}) });

      expect(schema).not.toContain('createdById');
    });

    test('adds the soft delete columns linked to the auth model', async () => {
      const { schema } = await generate({
        User: model('User', {}, true),
        Post: model('Post', { softDelete: true })
      });

      const postModel = schema.slice(
        schema.indexOf('model Post {'),
        schema.indexOf('}', schema.indexOf('model Post {'))
      );
      expect(postModel).toMatch(/deletedAt\s+DateTime\?/);
      expect(postModel).toContain(
        '@relation("PostDeletedByUser", fields: [deletedById], references: [id])'
      );
      expect(postModel).toMatch(/deletedById\s+Int\?/);
      // Only the foreign key is indexed, the deletedAt one is left to the model
      expect(postModel).toContain('@@index([deletedById])');
      expect(postModel).not.toContain('deletedAt])');

      const userModel = schema.slice(schema.indexOf('model User {'));
      expect(userModel).toContain(
        '/// Soft deleted models referenced with deletedById column'
      );
      expect(userModel).toMatch(
        /deletedPosts\s+Post\[]\s+@relation\("PostDeletedByUser"\)/
      );
    });

    test('adds only the deletion time without an auth model', async () => {
      const { schema } = await generate({
        Post: model('Post', { softDelete: true })
      });

      expect(schema).toMatch(/deletedAt\s+DateTime\?/);
      expect(schema).not.toContain('deletedById');
    });

    test('skips the soft delete columns of the other models', async () => {
      const { schema } = await generate({
        User: model('User', {}, true),
        Post: model('Post', {})
      });

      expect(schema).not.toContain('deletedAt');
      expect(schema).not.toContain('deletedById');
    });

    test('fails when a soft deleted model cascades into one without soft delete', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => {});

      const { status } = await generate({
        Post: model('Post', { softDelete: true }),
        Comment: model('Comment', {
          relations: {
            post: {
              model: 'Post',
              type: 'oneToMany',
              owner: true,
              onDelete: 'cascade'
            }
          }
        })
      });

      expect(status).toBe(2);
      expect(error).toHaveBeenCalledWith(
        "Model 'Comment' must enable 'softDelete', since its relation 'Comment.post' cascades on delete from the soft deleted model 'Post'."
      );
    });

    test('types the owning foreign key after the string id of the referenced model', async () => {
      const { schema } = await generate({
        User: model('User', { id: { type: 'string' } }),
        Post: model('Post', {
          relations: {
            author: { model: 'User', type: 'oneToMany', owner: true }
          }
        })
      });

      const postModel = schema.slice(schema.indexOf('model Post {'));
      expect(postModel).toMatch(/authorId\s+String\b/);
      expect(postModel).not.toMatch(/authorId\s+Int\b/);
    });

    test('types a one-to-one foreign key after the string id of the referenced model', async () => {
      const { schema } = await generate({
        User: model('User', { id: { type: 'string' } }),
        Profile: model('Profile', {
          relations: { user: { model: 'User', type: 'oneToOne', owner: true } }
        })
      });

      expect(schema).toMatch(/userId\s+String\s+@unique/);
    });

    test('types the generated back reference foreign key after the string id of the owner', async () => {
      const { schema } = await generate({
        User: model('User', {
          id: { type: 'string' },
          relations: { posts: { model: 'Post', type: 'oneToMany' } }
        }),
        Post: model('Post', {})
      });

      const postModel = schema.slice(schema.indexOf('model Post {'));
      expect(postModel).toContain(
        '@relation("UserPostsPost", fields: [userId], references: [id])'
      );
      expect(postModel).toMatch(/userId\s+String\?/);
    });

    test('keeps the relation fields of a string id model out of the back reference pass', async () => {
      const { schema } = await generate({
        User: model('User', { id: { type: 'string' } }),
        Post: model('Post', {
          id: { type: 'string' },
          relations: {
            author: { model: 'User', type: 'oneToMany', owner: true }
          }
        })
      });

      // A String foreign key column mistaken for a relation field would emit a
      // duplicate back reference on the User model
      const userModel = schema.slice(schema.indexOf('model User {'));
      expect(userModel.match(/@relation\("PostAuthorUser"\)/g)).toHaveLength(1);
      expect(userModel).toMatch(/posts\s+Post\[]/);
    });

    test('types the file foreign key after the string id of the file model', async () => {
      const { schema } = await generate({
        File: model('File', { id: { type: 'string' } }),
        Post: model('Post', { files: { image: {} } })
      });

      expect(schema).toMatch(/imageId\s+String\?\s+@unique/);
    });

    test('types the ownership column after the string id of the auth model', async () => {
      const { schema } = await generate({
        User: model('User', { id: { type: 'string' } }, true),
        Post: model('Post', {})
      });

      expect(schema).toContain(
        '@relation("PostCreatedByUser", fields: [createdById], references: [id])'
      );
      expect(schema).toMatch(/createdById\s+String\?/);
    });

    test('gives the owning foreign key the native type of the referenced id', async () => {
      databaseType = 'postgresql';

      const { schema } = await generate({
        User: model('User', { id: { type: 'string' } }),
        Post: model('Post', {
          relations: {
            author: { model: 'User', type: 'oneToMany', owner: true },
            editor: { model: 'User', type: 'oneToOne', owner: true }
          }
        })
      });

      const postModel = schema.slice(schema.indexOf('model Post {'));
      expect(postModel).toMatch(/authorId\s+String\s+@db\.Uuid/);
      expect(postModel).toMatch(/editorId\s+String\s+@unique @db\.Uuid/);
    });

    test('gives the generated back reference foreign key the native type of the owner id', async () => {
      databaseType = 'postgresql';

      const { schema } = await generate({
        User: model('User', {
          id: { generator: 'cuid(2)' },
          relations: { posts: { model: 'Post', type: 'oneToMany' } }
        }),
        Post: model('Post', {})
      });

      const postModel = schema.slice(schema.indexOf('model Post {'));
      expect(postModel).toMatch(/userId\s+String\?\s+@db\.VarChar\(24\)/);
    });

    test('gives the file foreign key the native type of the file id', async () => {
      databaseType = 'postgresql';

      const { schema } = await generate({
        File: model('File', { id: { type: 'string' } }),
        Post: model('Post', { files: { image: {} } })
      });

      expect(schema).toMatch(/imageId\s+String\?\s+@unique @db\.Uuid/);
    });

    test('gives the ownership column the native type of the auth model id', async () => {
      databaseType = 'postgresql';

      const { schema } = await generate({
        User: model('User', { id: { generator: 'nanoid()' } }, true),
        Post: model('Post', {})
      });

      expect(schema).toMatch(/createdById\s+String\?\s+@db\.VarChar\(21\)/);
    });

    test('adds single and composite indexes', async () => {
      const { schema } = await generate({
        Post: model('Post', {
          scalars: { title: { type: 'string' }, slug: { type: 'string' } },
          index: ['title', ['title', 'slug'], 'title']
        })
      });

      expect(schema).toContain('@@index(title)');
      expect(schema).toContain('@@index([title, slug])');
      expect(schema.match(/@@index\(title\)/g)).toHaveLength(1);
    });

    test('adds the sort order for signed index fields', async () => {
      const { schema } = await generate({
        Post: model('Post', {
          scalars: {
            title: { type: 'string' },
            slug: { type: 'string' },
            views: { type: 'int' }
          },
          index: ['-title', '+slug', ['-title', 'slug', '+views']]
        })
      });

      expect(schema).toContain('@@index(title(sort: Desc))');
      expect(schema).toContain('@@index(slug(sort: Asc))');
      expect(schema).toContain(
        '@@index([title(sort: Desc), slug, views(sort: Asc)])'
      );
    });

    test('writes the options of an index definition', async () => {
      const { schema } = await generate({
        Post: model('Post', {
          scalars: {
            title: { type: 'string' },
            status: { type: 'string' },
            publishedAt: { type: 'dateTime' }
          },
          index: [
            { fields: ['title'], type: 'gin', ops: 'gin_trgm_ops' },
            {
              fields: ['-publishedAt'],
              where: `"status" = 'Published'`,
              name: 'Post_published_idx'
            },
            { expression: 'lower("title")' }
          ],
          unique: [{ fields: ['title', 'status'], type: 'btree' }]
        })
      });

      expect(schema).toContain(
        '@@index([title(ops: raw("gin_trgm_ops"))], type: Gin)'
      );
      expect(schema).toContain(
        `@@index([publishedAt(sort: Desc)], where: raw("\\"status\\" = 'Published'"), map: "Post_published_idx")`
      );
      expect(schema).toContain('@@unique([title, status], type: BTree)');
      expect(schema).toContain('previewFeatures = ["partialIndexes"]');
      expect(schema).not.toContain('lower');
    });

    test('declares the generated columns the database has', () => {
      const schema = buildPrismaSchema(
        {
          Post: model('Post', {
            scalars: { title: { type: 'string' } },
            generatedColumns: {
              search: { dbType: 'tsvector', expression: 'x' },
              pending: { dbType: 'tsvector', expression: 'y' }
            }
          })
        },
        schemaPath,
        clientPath,
        true,
        'database',
        { Post: { search: "to_tsvector('simple'::regconfig, title)" } }
      );

      expect(schema).toMatch(
        /search\s+Unsupported\("tsvector"\)\?\s+@default\(dbgenerated\("to_tsvector\('simple'::regconfig, title\)"\)\)/
      );
      expect(schema).not.toContain('pending');
    });

    test('refuses an index definition without fields or an expression', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => {});
      const { status } = await generate({
        Post: model('Post', {
          scalars: { title: { type: 'string' } },
          index: [{ type: 'gin' }]
        })
      });

      expect(status).not.toBe(0);
      error.mockRestore();
    });

    test('keeps the same field indexed in both sort orders', async () => {
      const { schema } = await generate({
        Post: model('Post', {
          scalars: { title: { type: 'string' } },
          index: ['title', '-title', '-title']
        })
      });

      expect(schema).toContain('@@index(title)');
      expect(schema.match(/@@index\(title\(sort: Desc\)\)/g)).toHaveLength(1);
    });

    test('adds single and composite unique constraints', async () => {
      const { schema } = await generate({
        Post: model('Post', {
          scalars: { title: { type: 'string' }, slug: { type: 'string' } },
          unique: ['slug', ['title', '-slug'], 'slug']
        })
      });

      expect(schema).toContain('@@unique(slug)');
      expect(schema).toContain('@@unique([title, slug(sort: Desc)])');
      expect(schema.match(/@@unique\(slug\)/g)).toHaveLength(1);
    });

    test('indexes the foreign key columns', async () => {
      const { schema } = await generate({
        User: model('User', {}, true),
        Post: model('Post', {
          relations: {
            author: { model: 'User', type: 'oneToMany', owner: true },
            editor: { model: 'User', type: 'oneToOne', owner: true }
          }
        })
      });

      const postModel = schema.slice(
        schema.indexOf('model Post {'),
        schema.indexOf('}', schema.indexOf('model Post {'))
      );
      expect(postModel).toContain('@@index([authorId])');
      expect(postModel).toContain('@@index([createdById])');
      // A unique foreign key is already indexed by its constraint
      expect(postModel).not.toContain('@@index([editorId])');
    });

    test('indexes the foreign key a lone list side adds to the referenced model', async () => {
      const { schema } = await generate({
        User: model('User', {
          relations: { posts: { model: 'Post', type: 'oneToMany' } }
        }),
        Post: model('Post', {})
      });

      expect(schema.slice(schema.indexOf('model Post {'))).toContain(
        '@@index([userId])'
      );
    });

    test('skips the foreign key of a relation opting out of indexing', async () => {
      const { schema } = await generate({
        User: model('User', {
          relations: {
            drafts: { model: 'Draft', type: 'oneToMany', index: false }
          }
        }),
        Post: model('Post', {
          relations: {
            author: {
              model: 'User',
              type: 'oneToMany',
              owner: true,
              index: false
            }
          }
        }),
        Draft: model('Draft', {})
      });

      expect(schema).toMatch(/authorId\s+Int/);
      expect(schema).not.toContain('@@index([authorId])');
      // The opt-out also covers the foreign key added to the referenced model
      expect(schema).toMatch(/userId\s+Int\?/);
      expect(schema).not.toContain('@@index([userId])');
    });

    test('skips foreign keys an explicit index or unique constraint leads with', async () => {
      const { schema } = await generate({
        User: model('User', {}),
        Tag: model('Tag', {}),
        Post: model('Post', {
          scalars: { slug: { type: 'string' } },
          relations: {
            user: { model: 'User', type: 'oneToMany', owner: true },
            tag: { model: 'Tag', type: 'oneToMany', owner: true }
          },
          index: [['-userId', 'slug']],
          unique: [['tagId', 'slug']]
        })
      });

      expect(schema).not.toContain('@@index([userId])');
      expect(schema).not.toContain('@@index([tagId])');
      expect(schema).toContain('@@index([userId(sort: Desc), slug])');
      expect(schema).toContain('@@unique([tagId, slug])');
    });

    test('maps the model to a custom table name', async () => {
      const { schema } = await generate({
        Post: model('Post', { tableName: 'blog_posts' })
      });

      expect(schema).toContain('@@map("blog_posts")');
    });

    test('skips models with schema generation disabled', async () => {
      const { schema } = await generate({
        Post: model('Post', {}),
        Draft: model('Draft', { generateSchema: false })
      });

      expect(schema).toContain('model Post {');
      expect(schema).not.toContain('model Draft {');
    });

    test('adds the time series table of a model with series fields', async () => {
      databaseType = 'postgresql';
      const { status, schema } = await generate({
        Sensor: model('Sensor', {
          id: { type: 'string', generator: 'uuid()' },
          series: {
            temperature: { type: 'float' },
            errors: { type: 'int' },
            online: { type: 'boolean' }
          }
        })
      });

      expect(status).toBe(0);
      expect(schema).toMatch(
        /seriesPoints\s+SensorSeries\[\]\s+@relation\("SensorSeries"\)/
      );
      expect(schema).toContain('model SensorSeries {');
      expect(schema).toMatch(/resourceId\s+String\s+@db\.Uuid/);
      expect(schema).toMatch(/time\s+DateTime/);
      expect(schema).toMatch(/temperature\s+Float\?/);
      expect(schema).toMatch(/errors\s+Int\?/);
      expect(schema).toMatch(/online\s+Boolean\?/);
      expect(schema).toContain(
        'resource Sensor @relation("SensorSeries", fields: [resourceId], references: [id], onDelete: Cascade)'
      );
      expect(schema).toContain('@@id([resourceId, time])');
      expect(schema).not.toContain('@@map("SensorSeries")');
    });

    test('stores a spatial field as its GeoJSON and its bounding box', async () => {
      const { status, schema } = await generate({
        Store: model('Store', {
          spatial: {
            location: { type: 'point' },
            area: { type: 'polygon', required: false, index: false }
          }
        })
      });

      expect(status).toBe(0);
      expect(schema).toMatch(/location\s+Json\n/);
      expect(schema).toMatch(/locationMinLng\s+Float\?/);
      expect(schema).toMatch(/locationMaxLat\s+Float\?/);
      expect(schema).toMatch(/area\s+Json\?/);
      expect(schema).toContain('@@index([locationMinLng, locationMinLat])');
      expect(schema).not.toContain('@@index([areaMinLng, areaMinLat])');
      expect(schema).not.toContain('postgis');
    });

    test('adds the PostGIS geometry column of a spatial field', async () => {
      databaseType = 'postgresql';
      const status = await generatePrismaSchema(
        {
          Store: model('Store', {
            spatial: {
              location: { type: 'point' },
              shape: { type: 'geometry', required: false, index: false }
            }
          })
        },
        schemaPath,
        clientPath,
        true,
        true,
        'postgis'
      );
      const schema = fs.readFileSync(path.join(tempDir, schemaPath), 'utf8');

      expect(status).toBe(0);
      expect(schema).toContain('  extensions = [postgis]');
      expect(schema).toMatch(/previewFeatures\s+= \["postgresqlExtensions"\]/);
      expect(schema).toMatch(
        /locationGeom\s+Unsupported\("geometry\(Point, 4326\)"\)\?/
      );
      expect(schema).toMatch(
        /shapeGeom\s+Unsupported\("geometry\(Geometry, 4326\)"\)\?/
      );
      expect(schema).toContain('@@index([locationGeom], type: Gist)');
      expect(schema).not.toContain('@@index([shapeGeom], type: Gist)');
      // The bounding box columns too, which the box filters query
      expect(schema).toMatch(/shapeMaxLat\s+Float\?/);
      expect(schema).toContain('@@index([locationMinLng, locationMinLat])');
      expect(schema).not.toContain('@@index([shapeMinLng, shapeMinLat])');
    });

    describe('declares the timescaledb extension', () => {
      const spatial = { location: { type: 'point' } } as const;
      const series = { speed: { type: 'float' } } as const;
      const build = (
        models: Record<string, ResourceModel>,
        seriesTables = true,
        storage: 'postgis' | 'database' = 'postgis'
      ) =>
        buildPrismaSchema(
          models,
          schemaPath,
          clientPath,
          seriesTables,
          storage
        );

      beforeEach(() => {
        databaseType = 'postgresql';
        configOverrides.TIMESERIES_PROVIDER = 'timescale';
      });

      afterEach(() => {
        delete configOverrides.TIMESERIES_PROVIDER;
      });

      test('beside the PostGIS one, for series on the timescale provider', () => {
        expect(
          build({
            Store: model('Store', { spatial }),
            Vehicle: model('Vehicle', { series })
          })
        ).toContain('  extensions = [postgis, timescaledb]');
      });

      test('not on another provider', () => {
        configOverrides.TIMESERIES_PROVIDER = 'database';

        expect(
          build({ Vehicle: model('Vehicle', { spatial, series }) })
        ).toContain('  extensions = [postgis]');
      });

      test('not without series tables in the schema', () => {
        expect(build({ Store: model('Store', { spatial }) })).toContain(
          '  extensions = [postgis]'
        );
        expect(
          build({ Vehicle: model('Vehicle', { spatial, series }) }, false)
        ).toContain('  extensions = [postgis]');
        expect(
          build({
            Store: model('Store', { spatial }),
            Vehicle: model('Vehicle', { series, generateSchema: false })
          })
        ).toContain('  extensions = [postgis]');
      });

      test('not without PostGIS, where Prisma ignores the extensions', () => {
        const schema = build(
          { Vehicle: model('Vehicle', { spatial, series }) },
          true,
          'database'
        );

        expect(schema).not.toContain('extensions');
        expect(schema).not.toContain('postgresqlExtensions');
      });
    });

    test('stores the GeoJSON of SQL Server in a string column', async () => {
      databaseType = 'sqlserver';
      const status = await generatePrismaSchema(
        { Store: model('Store', { spatial: { location: { type: 'point' } } }) },
        schemaPath,
        clientPath,
        true,
        true,
        'postgis'
      );
      const schema = fs.readFileSync(path.join(tempDir, schemaPath), 'utf8');

      expect(status).toBe(0);
      expect(schema).toMatch(/location\s+String\s+@db\.NVarChar\(Max\)/);
      expect(schema).toMatch(/locationMinLng\s+Float\?/);
      expect(schema).toMatch(/previewFeatures\s+= \["partialIndexes"\]/);
    });

    test('maps the series table of a model with a table name', async () => {
      const { schema } = await generate({
        Sensor: model('Sensor', {
          tableName: 'sensors',
          series: { load: { type: 'float' } }
        }),
        Meter: model('Meter', {
          series: { load: { type: 'float' } },
          seriesOptions: { tableName: 'meter_points' }
        })
      });

      expect(schema).toContain('@@map("sensors_series")');
      expect(schema).toContain('@@map("meter_points")');
    });

    test('fails for a model or field conflicting with the series of a model', async () => {
      jest.spyOn(console, 'error').mockImplementation(() => {});

      const { status } = await generate({
        Sensor: model('Sensor', {
          scalars: { seriesPoints: { type: 'int' } },
          series: { load: { type: 'float' }, resource: { type: 'int' } }
        }),
        SensorSeries: model('SensorSeries', {})
      });

      expect(status).toBe(2);
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining("Model 'SensorSeries' conflicts")
      );
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining("Field 'Sensor.seriesPoints' conflicts")
      );
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining("Series field 'Sensor.resource' conflicts")
      );
    });

    test('restores the previous schema when the Prisma generator fails', async () => {
      const schemaFile = path.join(tempDir, schemaPath);
      fs.mkdirSync(path.dirname(schemaFile), { recursive: true });
      fs.writeFileSync(schemaFile, '// previous schema', 'utf8');
      jest.spyOn(console, 'error').mockImplementation(() => {});
      runProcess.mockResolvedValue(1);

      const { status, schema } = await generate({ Post: model('Post', {}) });

      expect(status).toBe(1);
      expect(schema).toBe('// previous schema');
    });

    test('returns 2 and keeps the process alive when the generation throws', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => {});

      const status = await generatePrismaSchema(
        { Post: { name: 'Post' } as any },
        schemaPath,
        clientPath,
        true
      );

      expect(status).toBe(2);
      expect(error).toHaveBeenCalled();
    });

    describe('on SQL Server', () => {
      const line = (schema: string, field: string) =>
        schema
          .split('\n')
          .find((l) => new RegExp(`^\\s*${field}\\s`).test(l))
          ?.trim()
          .replace(/\s+/g, ' ');

      beforeEach(() => {
        databaseType = 'sqlserver';
      });

      test('stores an enum in a string column sized to its longest value', async () => {
        const { schema } = await generate({
          Post: model('Post', {
            scalars: {
              status: {
                type: 'enum',
                values: ['Draft', 'Published'],
                default: 'Draft'
              }
            }
          })
        });

        expect(line(schema, 'status')).toBe(
          'status String @default("Draft") @db.NVarChar(9)'
        );
        expect(schema).not.toContain('enum PostStatus');
      });

      test('stores a JSON value serialized in a text column', async () => {
        const { schema } = await generate({
          Post: model('Post', {
            scalars: {
              meta: { type: 'json', required: false, default: { tags: [] } }
            }
          })
        });

        expect(line(schema, 'meta')).toBe(
          'meta String? @default("{\\"tags\\":[]}") @db.NVarChar(Max)'
        );
      });

      test('never cascades the audit relations of the auth model', async () => {
        const { schema } = await generate({
          User: model('User', {}, true),
          Post: model('Post', { softDelete: true })
        });

        for (const relation of ['PostCreatedByUser', 'PostDeletedByUser']) {
          expect(schema).toContain(
            `@relation("${relation}", fields: [${relation.includes('Created') ? 'createdById' : 'deletedById'}], references: [id], onDelete: NoAction, onUpdate: NoAction)`
          );
        }
      });

      test('never cascades a self relation', async () => {
        const { schema } = await generate({
          Employee: model('Employee', {
            relations: {
              manager: {
                type: 'oneToMany',
                model: 'Employee',
                owner: true,
                required: false
              }
            }
          })
        });

        expect(line(schema, 'manager')).toContain(
          'onDelete: NoAction, onUpdate: NoAction)'
        );
      });

      test('keeps the declared actions before the implicit ones forming a second path', async () => {
        const { schema } = await generate({
          Department: model('Department', {}),
          Position: model('Position', {
            relations: {
              department: {
                type: 'oneToMany',
                model: 'Department',
                owner: true,
                onDelete: 'cascade',
                onUpdate: 'cascade'
              }
            }
          }),
          Employee: model('Employee', {
            relations: {
              department: {
                type: 'oneToMany',
                model: 'Department',
                owner: true,
                required: false
              },
              position: {
                type: 'oneToMany',
                model: 'Position',
                owner: true,
                required: false
              }
            }
          })
        });

        const departmentRelations = schema
          .split('\n')
          .filter((l) => /^\s*department\s/.test(l));
        expect(departmentRelations[0]).toContain(
          'onDelete: Cascade, onUpdate: Cascade)'
        );
        expect(departmentRelations[1]).toContain(
          'onDelete: SetNull, onUpdate: NoAction)'
        );
        // Department reaches Employee directly already, not through Position
        expect(line(schema, 'position')).toContain(
          'onDelete: NoAction, onUpdate: NoAction)'
        );
      });

      test('turns a restricting relation into no action', async () => {
        const { schema } = await generate({
          Author: model('Author', {}),
          Post: model('Post', {
            relations: {
              author: {
                type: 'oneToMany',
                model: 'Author',
                owner: true,
                onDelete: 'restrict'
              }
            }
          })
        });

        expect(line(schema, 'author')).toContain(
          'onDelete: NoAction, onUpdate: NoAction)'
        );
      });

      test('enables the partial indexes of the Prisma client', async () => {
        const { schema } = await generate({ Post: model('Post', {}) });

        expect(schema).toContain(
          [
            'generator client {',
            '  provider        = "prisma-client"',
            '  output          = "./client"',
            '  previewFeatures = ["partialIndexes"]',
            '}'
          ].join('\n')
        );
      });

      test('indexes the values of an optional unique column, since a unique constraint holds one NULL', async () => {
        const { schema } = await generate({
          File: model('File', {}),
          Author: model('Author', {}),
          Post: model('Post', {
            scalars: {
              slug: { type: 'string', unique: true },
              code: { type: 'string', unique: true, required: false }
            },
            relations: {
              author: {
                type: 'oneToOne',
                model: 'Author',
                owner: true,
                required: false
              }
            },
            files: { cover: {} }
          })
        });

        expect(line(schema, 'slug')).toContain('@unique');
        for (const column of ['code', 'authorId', 'coverId']) {
          expect(line(schema, column)).not.toContain('@unique');
          expect(schema).toContain(
            `@@unique([${column}], where: { ${column}: { not: null } })`
          );
        }
      });

      test('sets null the file of a single file field', async () => {
        const { schema } = await generate({
          File: model('File', {}),
          Post: model('Post', { files: { cover: {} } })
        });

        expect(line(schema, 'cover')).toContain(
          'onDelete: SetNull, onUpdate: NoAction)'
        );
      });
    });
  });

  describe('buildPrismaSchema', () => {
    test('builds the schema generatePrismaSchema writes, without a file or the client', async () => {
      const models = {
        Post: model('Post', { scalars: { title: { type: 'string' } } })
      };

      const built = buildPrismaSchema(models, schemaPath, clientPath);

      expect(fs.existsSync(path.join(tempDir, schemaPath))).toBe(false);
      expect(runProcess).not.toHaveBeenCalled();
      expect(built).toContain('model Post {');
      expect(built).toBe((await generate(models)).schema);
    });
  });

  describe('buildPrismaSchema of tenant models', () => {
    afterEach(() => {
      delete configOverrides.TENANCY_ENABLED;
      resetContext();
    });

    test('gives a model belonging to a tenant its indexed foreign key, restricting the delete of the tenant', () => {
      resetContext();
      configOverrides.TENANCY_ENABLED = true;
      databaseType = 'postgresql';
      const models = {
        Tenant: createModel({
          name: 'Tenant',
          scalars: { name: { type: 'string' } }
        }),
        Post: createModel({
          name: 'Post',
          tenant: true,
          scalars: { title: { type: 'string' } }
        }),
        Country: createModel({
          name: 'Country',
          tenant: false,
          scalars: { name: { type: 'string' } }
        })
      };

      const built = buildPrismaSchema(models, schemaPath, clientPath);
      const block = (name: string) =>
        built.slice(built.indexOf(`model ${name} {`)).split('\n}')[0];

      expect(block('Post')).toMatch(
        /tenant\s+Tenant\? @relation\("PostTenantTenant", fields: \[tenantId\], references: \[id\], onDelete: Restrict\)/
      );
      expect(block('Post')).toMatch(/tenantId\s+Int\?/);
      expect(block('Post')).toContain('@@index([tenantId])');
      expect(block('Tenant')).toMatch(
        /posts\s+Post\[\] @relation\("PostTenantTenant"\)/
      );
      expect(block('Country')).not.toContain('tenant');
    });
  });

  describe('validateRelations', () => {
    test('reports a relation to a model that is not defined', () => {
      expect(
        validateRelations({
          Post: model('Post', {
            relations: { author: { model: 'Writer', type: 'oneToMany' } }
          })
        })
      ).toEqual([
        "Relation 'Post.author' references the model 'Writer', which is not defined."
      ]);
    });
  });
});

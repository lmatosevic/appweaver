// fkill is ESM only
jest.mock('fkill', () => ({ __esModule: true, default: jest.fn() }));

const runProcessOutput = jest.fn();
jest.mock('../../utils', () => ({
  ...jest.requireActual('../../utils'),
  runProcessOutput: (...args: any[]) => runProcessOutput(...args)
}));

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ResourceModel } from '@appweaver/common';
import {
  parseGeneratedDefaults,
  readGeneratedDefaults
} from '../../generate/generated-columns';

const pulled = `model Post {
  id     Int                      @id
  search Unsupported("tsvector")? @default(dbgenerated("to_tsvector('simple'::regconfig, \\"title\\")"))
  other  Unsupported("tsvector")?
}

model users_table {
  id   Int                      @id
  name Unsupported("tsvector")? @default(dbgenerated("lower(name)"))

  @@map("users")
}
`;

describe('parseGeneratedDefaults', () => {
  test('reads the generated expressions by table and column', () => {
    expect(parseGeneratedDefaults(pulled)).toEqual({
      Post: { search: `to_tsvector('simple'::regconfig, \\"title\\")` },
      users: { name: 'lower(name)' }
    });
  });
});

describe('readGeneratedDefaults', () => {
  const models = {
    Post: {
      name: 'Post',
      config: {
        name: 'Post',
        generatedColumns: { search: { dbType: 'tsvector', expression: 'x' } }
      }
    } as unknown as ResourceModel
  };

  beforeEach(() => runProcessOutput.mockReset());

  test('reads nothing without a generated column', async () => {
    expect(await readGeneratedDefaults({}, 'schema.prisma')).toEqual({});
    expect(runProcessOutput).not.toHaveBeenCalled();
  });

  test('reads the database', async () => {
    runProcessOutput.mockResolvedValue({ code: 0, stdout: pulled });

    expect(
      (await readGeneratedDefaults(models, 'schema.prisma')).Post
    ).toBeDefined();
    expect(runProcessOutput).toHaveBeenCalledWith('prisma', [
      'db',
      'pull',
      '--print'
    ]);
  });

  test('falls back on the Prisma schema of the project', async () => {
    runProcessOutput.mockResolvedValue({ code: 1, stdout: '' });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weaver-columns-'));
    const schemaPath = path.join(dir, 'schema.prisma');
    fs.writeFileSync(schemaPath, pulled);

    expect(await readGeneratedDefaults(models, schemaPath)).toEqual(
      parseGeneratedDefaults(pulled)
    );
    expect(await readGeneratedDefaults(models, path.join(dir, 'x'))).toEqual(
      {}
    );
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

let mockVersion: string | undefined;
jest.mock('typescript', () => {
  const actual = jest.requireActual('typescript');
  return {
    ...actual,
    get versionMajorMinor() {
      return mockVersion ?? actual.versionMajorMinor;
    }
  };
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import {
  findOutdatedTsconfigs,
  printTsconfigHint,
  updateOutdatedTsconfigs
} from '../../upgrade/tsconfig-options';

/** The config of a project created before TypeScript 6. */
const CREATED = `{
  "compilerOptions": {
    "module": "CommonJS",
    "baseUrl": "./",
    "strict": true,
    "paths": {
      "@/*": ["./src/*"],
      "@db/*": ["./database/*"]
    }
  },
  "exclude": ["node_modules", "dist", "temp"]
}
`;

describe('tsconfig-options', () => {
  let dir: string;

  const write = (content: string, file: string = 'tsconfig.json') =>
    fs.writeFileSync(path.join(dir, file), content);
  const read = (file: string = 'tsconfig.json') =>
    fs.readFileSync(path.join(dir, file), 'utf8');
  /** The options after an update, failing on a syntax error. */
  const options = () => {
    const { config, error } = ts.parseConfigFileTextToJson('', read());
    expect(error).toBeUndefined();
    return config.compilerOptions;
  };

  beforeEach(() => {
    mockVersion = undefined;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-tsconfig-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  describe('findOutdatedTsconfigs', () => {
    test('reports the baseUrl and the missing types', async () => {
      write(CREATED);

      await expect(findOutdatedTsconfigs(dir)).resolves.toEqual([
        { file: 'tsconfig.json', baseUrl: true, types: true }
      ]);
    });

    test('does not ask for the types a config may inherit', async () => {
      write('{ "extends": "./base.json", "compilerOptions": {} }');
      write('{ "extends": "./tsconfig.json" }', 'tsconfig.build.json');

      await expect(findOutdatedTsconfigs(dir)).resolves.toEqual([]);
    });

    test.each(['5.9', '7.1'])(
      'reports nothing on TypeScript %s',
      async (version) => {
        write(CREATED);
        mockVersion = version;

        await expect(findOutdatedTsconfigs(dir)).resolves.toEqual([]);
        await expect(updateOutdatedTsconfigs(dir)).resolves.toEqual([]);
        expect(read()).toBe(CREATED);
      }
    );

    test('accepts the config of a new project', async () => {
      const template = path.join(__dirname, '../../../create/templates/base');
      for (const file of ['tsconfig.json', 'tsconfig.build.json']) {
        write(fs.readFileSync(path.join(template, file), 'utf8'), file);
      }

      await expect(findOutdatedTsconfigs(dir)).resolves.toEqual([]);
    });

    test('ignores a file without options or with invalid ones', async () => {
      write('');
      write('{ "compilerOptions": [] }', 'tsconfig.a.json');
      write(
        '{ "compilerOptions": { "baseUrl": 1, "types": [] } }',
        'tsconfig.b.json'
      );

      await expect(findOutdatedTsconfigs(dir)).resolves.toEqual([]);
    });
  });

  describe('updateOutdatedTsconfigs', () => {
    test('updates the config of a created project once', async () => {
      write(CREATED);
      write('{ "extends": "./tsconfig.json" }', 'tsconfig.build.json');

      await expect(updateOutdatedTsconfigs(dir)).resolves.toEqual([
        'tsconfig.json'
      ]);
      expect(read()).toBe(CREATED.replace('"baseUrl": "./"', '"types": ["*"]'));
      await expect(updateOutdatedTsconfigs(dir)).resolves.toEqual([]);
    });

    test('keeps the comments and the types of the project', async () => {
      write(`{
  // The options
  "compilerOptions": {
    "types": ["node"], // Only Node
    "baseUrl": ".",
    /* Checked */ "strict": true
  }
}
`);
      await updateOutdatedTsconfigs(dir);

      expect(read()).toBe(`{
  // The options
  "compilerOptions": {
    "types": ["node"], // Only Node
    /* Checked */ "strict": true
  }
}
`);
    });

    test('removes a baseUrl that is the last option', async () => {
      write(`{
  "compilerOptions": {
    "types": [],
    "baseUrl": "."
  }
}
`);
      await updateOutdatedTsconfigs(dir);

      expect(JSON.parse(read())).toEqual({ compilerOptions: { types: [] } });
    });

    test('makes the paths relative to the config file', async () => {
      write(
        JSON.stringify({
          compilerOptions: {
            types: [],
            baseUrl: './src',
            paths: {
              '@/*': ['*'],
              '@lib/*': ['./lib/*', '../lib/*'],
              '@out/*': ['../../out/*'],
              '@root/*': ['/opt/lib/*']
            }
          }
        })
      );
      await updateOutdatedTsconfigs(dir);

      expect(options()).toEqual({
        types: [],
        paths: {
          '@/*': ['./src/*'],
          '@lib/*': ['./src/lib/*', './lib/*'],
          '@out/*': ['../out/*'],
          '@root/*': ['/opt/lib/*']
        }
      });
    });

    test.each([
      ['{\n  "compilerOptions": {\n    "strict": true\n  }\n}', true],
      ['{ "compilerOptions": {} }', undefined]
    ])('adds the missing types to %j', async (content, strict) => {
      write(content);
      await updateOutdatedTsconfigs(dir);

      expect(options()).toEqual({ types: ['*'], ...(strict && { strict }) });
      expect(() => JSON.parse(read())).not.toThrow();
    });
  });

  describe('printTsconfigHint', () => {
    test('names the outdated files, or prints nothing', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation();
      write('{ "compilerOptions": { "types": [] } }');
      await printTsconfigHint(dir);
      expect(error).not.toHaveBeenCalled();

      write(CREATED);
      await printTsconfigHint(dir);
      expect(error).toHaveBeenCalledWith(
        expect.stringMatching(/tsconfig\.json is written.*`weaver upgrade`/)
      );
    });
  });
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Type } from 'typebox';
import {
  loadConfigFromEnv,
  loadConfigFromFile,
  loadConfigFromFiles,
  loadPackageJson
} from '../../config/config-loader';
import { CONFIG_NAME } from '../../constants';

const schema = Type.Object({
  APP_NAME: Type.String({ default: 'Appweaver' }),
  APP_ENV: Type.String({ default: 'prod', mapFrom: 'TEST_NODE_ENV' }),
  LOG_LEVEL: Type.String({ default: 'info' }),
  LOG_PRETTY: Type.Boolean({ default: false }),
  SERVER_HEADERS: Type.Array(Type.String(), { default: ['default'] }),
  EMPTY_VALUE: Type.String()
});

describe('config-loader', () => {
  let tempDir: string;
  let originalCwd: string;
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalCwd = process.cwd();
    originalEnv = { ...process.env };
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-config-'));
    process.chdir(tempDir);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, originalEnv);
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  describe('loadConfigFromEnv', () => {
    test('maps environment variables declared in the schema', () => {
      process.env.APP_NAME = 'From Env';
      process.env.LOG_LEVEL = 'debug';

      const { config } = loadConfigFromEnv(schema);

      expect(config['APP_NAME']).toBe('From Env');
      expect(config['LOG_LEVEL']).toBe('debug');
    });

    test('parses array properties using a comma delimiter', () => {
      process.env.SERVER_HEADERS = 'a,b,c';

      const { config } = loadConfigFromEnv(schema);

      expect(config['SERVER_HEADERS']).toEqual(['a', 'b', 'c']);
    });

    test('parses boolean properties', () => {
      process.env.LOG_PRETTY = 'YES';

      expect(loadConfigFromEnv(schema).config['LOG_PRETTY']).toBe(true);

      process.env.LOG_PRETTY = 'nope';

      expect(loadConfigFromEnv(schema).config['LOG_PRETTY']).toBe(false);
    });

    test('renames a variable declared with mapFrom', () => {
      process.env.TEST_NODE_ENV = 'staging';

      const { config } = loadConfigFromEnv(schema);

      expect(config['APP_ENV']).toBe('staging');
    });

    test('stores unknown variables under the prefixed key', () => {
      process.env.SOME_CUSTOM_VAR = 'custom';

      const { config } = loadConfigFromEnv(schema);

      expect(config[`_${CONFIG_NAME}_SOME_CUSTOM_VAR`]).toBe('custom');
      expect(config['SOME_CUSTOM_VAR']).toBeUndefined();
    });

    test('skips known variables with an empty value', () => {
      process.env.EMPTY_VALUE = '';

      const { config } = loadConfigFromEnv(schema);

      expect('EMPTY_VALUE' in config).toBe(false);
    });

    test('expands the references of the .env files to other environment variables', () => {
      process.env.TEST_BASE_DIR = '/data';
      fs.writeFileSync(
        path.join(tempDir, '.env'),
        'TEST_FULL_DIR=${TEST_BASE_DIR}/storage\n'
      );

      const { config } = loadConfigFromEnv(schema);

      expect(config[`_${CONFIG_NAME}_TEST_FULL_DIR`]).toBe('/data/storage');
      expect(process.env.TEST_FULL_DIR).toBe('/data/storage');
    });

    test('keeps a value the environment already had as it is, in a reference too', () => {
      const password = "pa$$w0rd$HOME${HOME}$&$'end";
      process.env.TEST_PASSWORD = password;
      fs.writeFileSync(
        path.join(tempDir, '.env'),
        'TEST_PASSWORD=other\nTEST_URL=db://${TEST_PASSWORD}@host\nTEST_LITERAL=a\\$b\n'
      );

      loadConfigFromEnv(schema);
      // As in a process started with this environment, by the CLI
      const { config } = loadConfigFromEnv(schema);

      expect(process.env.TEST_PASSWORD).toBe(password);
      expect(config[`_${CONFIG_NAME}_TEST_PASSWORD`]).toBe(password);
      expect(process.env.TEST_URL).toBe(`db://${password}@host`);
      expect(process.env.TEST_LITERAL).toBe('a$b');
    });

    test('keeps a variable of the environment over the default .env file, never over the specific one', () => {
      process.env.NODE_ENV = 'dev';
      process.env.TEST_KEPT = 'environment';
      process.env.TEST_REPLACED = 'environment';
      fs.writeFileSync(
        path.join(tempDir, '.env'),
        'TEST_KEPT=base\nTEST_NEW=${TEST_KEPT}/new\n'
      );
      fs.writeFileSync(
        path.join(tempDir, '.env.dev'),
        'TEST_REPLACED="specific"\n'
      );

      loadConfigFromEnv(schema);

      expect(process.env.TEST_KEPT).toBe('environment');
      expect(process.env.TEST_NEW).toBe('environment/new');
      expect(process.env.TEST_REPLACED).toBe('specific');
    });

    test('rejects a reference of the .env files that never ends', () => {
      fs.writeFileSync(
        path.join(tempDir, '.env'),
        'TEST_SELF=$TEST_SELF:/x\nTEST_OTHER=$TEST_SELF/bin\n'
      );

      expect(() => loadConfigFromEnv(schema)).toThrow(
        'Invalid config: TEST_OTHER is a reference of the .env files that never ends'
      );
    });

    test('reports no files when no .env file exists', () => {
      expect(loadConfigFromEnv(schema).files).toEqual([]);
    });

    test('falls back to the prod .env file when NODE_ENV is not set', () => {
      delete process.env.NODE_ENV;
      fs.writeFileSync(path.join(tempDir, '.env.prod'), 'DOTENV_PROD=prod\n');

      const { config, files } = loadConfigFromEnv(schema);

      expect(files).toEqual(['.env.prod']);
      expect(config[`_${CONFIG_NAME}_DOTENV_PROD`]).toBe('prod');
    });

    test('loads the dev .env file for the development environment', () => {
      process.env.NODE_ENV = 'development';
      fs.writeFileSync(path.join(tempDir, '.env.dev'), 'DOTENV_DEV=dev\n');

      const { config, files } = loadConfigFromEnv(schema);

      expect(files).toEqual(['.env.dev']);
      expect(config[`_${CONFIG_NAME}_DOTENV_DEV`]).toBe('dev');
    });

    test('loads the default and the environment specific .env files', () => {
      process.env.NODE_ENV = 'test';
      fs.writeFileSync(
        path.join(tempDir, '.env'),
        'DOTENV_ONLY=base\nDOTENV_OVERRIDDEN=base\n'
      );
      fs.writeFileSync(
        path.join(tempDir, '.env.test'),
        'DOTENV_OVERRIDDEN=override\n'
      );

      const { config, files } = loadConfigFromEnv(schema);

      expect(files).toEqual(['.env', '.env.test']);
      expect(config[`_${CONFIG_NAME}_DOTENV_ONLY`]).toBe('base');
      expect(config[`_${CONFIG_NAME}_DOTENV_OVERRIDDEN`]).toBe('override');
    });
  });

  describe('loadConfigFromFile', () => {
    const writeConfig = (name: string, data: Record<string, any>): string => {
      const filePath = path.join(tempDir, name);
      fs.writeFileSync(filePath, JSON.stringify(data));
      return filePath;
    };

    test('returns null when the file does not exist', () => {
      expect(loadConfigFromFile(schema, './missing.json')).toBeNull();
    });

    test('flattens the nested config into upper snake case keys', () => {
      const filePath = writeConfig('appweaver.json', {
        config: { app: { name: 'From File' }, logLevel: 'trace' }
      });

      const config = loadConfigFromFile(schema, filePath);

      expect(config).toMatchObject({
        APP_NAME: 'From File',
        LOG_LEVEL: 'trace'
      });
    });

    test('keeps array values intact', () => {
      const filePath = writeConfig('appweaver.json', {
        config: { server: { headers: ['a', 'b'] } }
      });

      expect(loadConfigFromFile(schema, filePath)?.['SERVER_HEADERS']).toEqual([
        'a',
        'b'
      ]);
    });

    test('keeps boolean and numeric values intact', () => {
      const filePath = writeConfig('appweaver.json', {
        config: { logPretty: true }
      });

      expect(loadConfigFromFile(schema, filePath)?.['LOG_PRETTY']).toBe(true);
    });

    test('stores unknown properties under the prefixed key', () => {
      const filePath = writeConfig('appweaver.json', {
        config: { custom: { deepValue: 'x' } }
      });

      expect(
        loadConfigFromFile(schema, filePath)?.[
          `_${CONFIG_NAME}_CUSTOM_DEEP_VALUE`
        ]
      ).toBe('x');
    });

    test('skips known properties with an empty, null or undefined value', () => {
      const filePath = writeConfig('appweaver.json', {
        config: { emptyValue: '', appName: null }
      });

      const config = loadConfigFromFile(schema, filePath);

      expect('EMPTY_VALUE' in (config ?? {})).toBe(false);
      expect('APP_NAME' in (config ?? {})).toBe(false);
    });

    test('returns an empty object when the file has no config section', () => {
      const filePath = writeConfig('appweaver.json', {});
      expect(loadConfigFromFile(schema, filePath)).toEqual({});
    });

    test('throws for malformed JSON', () => {
      const filePath = path.join(tempDir, 'broken.json');
      fs.writeFileSync(filePath, '{ not json');
      expect(() => loadConfigFromFile(schema, filePath)).toThrow();
    });

    test('expands environment variable references in string values', () => {
      process.env.TEST_DB_USER = 'user';
      process.env.TEST_DB_PASSWORD = 'secret';
      const filePath = writeConfig('appweaver.json', {
        config: {
          app: { name: 'postgresql://${TEST_DB_USER}:${TEST_DB_PASSWORD}@db' }
        }
      });

      expect(loadConfigFromFile(schema, filePath)?.['APP_NAME']).toBe(
        'postgresql://user:secret@db'
      );
    });

    test('expands the references in each string of an array value', () => {
      process.env.TEST_HEADER = 'b';
      const filePath = writeConfig('appweaver.json', {
        config: { server: { headers: ['a', '${TEST_HEADER}'] } }
      });

      expect(loadConfigFromFile(schema, filePath)?.['SERVER_HEADERS']).toEqual([
        'a',
        'b'
      ]);
    });

    test('uses the default value of an unset or empty reference', () => {
      delete process.env.TEST_UNSET_HOST;
      process.env.TEST_EMPTY_HOST = '';
      process.env.TEST_SET_HOST = 'postgres';
      const filePath = writeConfig('appweaver.json', {
        config: {
          app: { name: '${TEST_UNSET_HOST:-localhost}' },
          logLevel: '${TEST_EMPTY_HOST:-localhost}',
          custom: { host: '${TEST_SET_HOST:-localhost}' }
        }
      });

      const config = loadConfigFromFile(schema, filePath);

      expect(config?.['APP_NAME']).toBe('localhost');
      expect(config?.['LOG_LEVEL']).toBe('localhost');
      expect(config?.[`_${CONFIG_NAME}_CUSTOM_HOST`]).toBe('postgres');
    });

    test('expands an unset reference to an empty string', () => {
      delete process.env.TEST_UNSET;
      const filePath = writeConfig('appweaver.json', {
        config: { app: { name: 'a${TEST_UNSET}b' }, logLevel: '${TEST_UNSET}' }
      });

      const config = loadConfigFromFile(schema, filePath);

      expect(config?.['APP_NAME']).toBe('ab');
      // Skipped like an empty value, so the schema default applies
      expect('LOG_LEVEL' in (config ?? {})).toBe(false);
    });

    test('keeps an escaped reference literal', () => {
      process.env.TEST_ESCAPED = 'expanded';
      const filePath = writeConfig('appweaver.json', {
        config: { app: { name: '\\${TEST_ESCAPED} $TEST_ESCAPED' } }
      });

      expect(loadConfigFromFile(schema, filePath)?.['APP_NAME']).toBe(
        '${TEST_ESCAPED} $TEST_ESCAPED'
      );
    });

    test('resolves a relative file path against the cwd', () => {
      writeConfig('relative.json', { config: { app: { name: 'Relative' } } });
      expect(loadConfigFromFile(schema, './relative.json')?.['APP_NAME']).toBe(
        'Relative'
      );
    });
  });

  describe('loadConfigFromFiles', () => {
    test('returns an empty config when no file exists', () => {
      expect(loadConfigFromFiles(schema)).toEqual({ config: {}, files: [] });
    });

    test('loads only the global config file', () => {
      process.env.NODE_ENV = 'test';
      fs.writeFileSync(
        path.join(tempDir, `${CONFIG_NAME}.json`),
        JSON.stringify({ config: { app: { name: 'Global' } } })
      );

      const { config, files } = loadConfigFromFiles(schema);

      expect(files).toEqual([`./${CONFIG_NAME}.json`]);
      expect(config['APP_NAME']).toBe('Global');
    });

    test('merges the environment specific file over the global one', () => {
      process.env.NODE_ENV = 'test';
      fs.writeFileSync(
        path.join(tempDir, `${CONFIG_NAME}.json`),
        JSON.stringify({
          config: { app: { name: 'Global' }, logLevel: 'info' }
        })
      );
      fs.writeFileSync(
        path.join(tempDir, `${CONFIG_NAME}.test.json`),
        JSON.stringify({ config: { logLevel: 'debug' } })
      );

      const { config, files } = loadConfigFromFiles(schema);

      expect(files).toEqual([
        `./${CONFIG_NAME}.json`,
        `./${CONFIG_NAME}.test.json`
      ]);
      expect(config['APP_NAME']).toBe('Global');
      expect(config['LOG_LEVEL']).toBe('debug');
    });

    test('loads the prod file for the production environment', () => {
      process.env.NODE_ENV = 'production';
      fs.writeFileSync(
        path.join(tempDir, `${CONFIG_NAME}.prod.json`),
        JSON.stringify({ config: { logLevel: 'warn' } })
      );

      const { config, files } = loadConfigFromFiles(schema);

      expect(files).toEqual([`./${CONFIG_NAME}.prod.json`]);
      expect(config['LOG_LEVEL']).toBe('warn');
    });

    test('loads the prod file when NODE_ENV is not set', () => {
      delete process.env.NODE_ENV;
      fs.writeFileSync(
        path.join(tempDir, `${CONFIG_NAME}.prod.json`),
        JSON.stringify({ config: { logLevel: 'warn' } })
      );

      const { files } = loadConfigFromFiles(schema);

      expect(files).toEqual([`./${CONFIG_NAME}.prod.json`]);
    });

    test('merges the inline environment section over the global config', () => {
      process.env.NODE_ENV = 'test';
      fs.writeFileSync(
        path.join(tempDir, `${CONFIG_NAME}.json`),
        JSON.stringify({
          config: { app: { name: 'Global' }, log: { level: 'info' } },
          environments: {
            test: { log: { level: 'silent', pretty: true } },
            dev: { log: { level: 'debug' } }
          }
        })
      );

      const { config, files } = loadConfigFromFiles(schema);

      expect(files).toEqual([
        `./${CONFIG_NAME}.json`,
        `./${CONFIG_NAME}.json#environments.test`
      ]);
      expect(config['APP_NAME']).toBe('Global');
      expect(config['LOG_LEVEL']).toBe('silent');
      expect(config['LOG_PRETTY']).toBe(true);
    });

    test('resolves the names of the inline environment sections', () => {
      process.env.NODE_ENV = 'dev';
      fs.writeFileSync(
        path.join(tempDir, `${CONFIG_NAME}.json`),
        JSON.stringify({
          environments: { development: { log: { level: 'debug' } } }
        })
      );

      const { config, files } = loadConfigFromFiles(schema);

      expect(files).toEqual([
        `./${CONFIG_NAME}.json`,
        `./${CONFIG_NAME}.json#environments.development`
      ]);
      expect(config['LOG_LEVEL']).toBe('debug');
    });

    test('expands the environment variables of the inline sections', () => {
      process.env.NODE_ENV = 'test';
      process.env.TEST_APP_NAME = 'Expanded';
      fs.writeFileSync(
        path.join(tempDir, `${CONFIG_NAME}.json`),
        JSON.stringify({
          environments: { test: { app: { name: '${TEST_APP_NAME}' } } }
        })
      );

      expect(loadConfigFromFiles(schema).config['APP_NAME']).toBe('Expanded');
    });

    test('merges the environment specific file over the inline section', () => {
      process.env.NODE_ENV = 'test';
      fs.writeFileSync(
        path.join(tempDir, `${CONFIG_NAME}.json`),
        JSON.stringify({
          config: { app: { name: 'Global' } },
          environments: {
            test: { app: { name: 'Inline' }, log: { level: 'silent' } }
          }
        })
      );
      fs.writeFileSync(
        path.join(tempDir, `${CONFIG_NAME}.test.json`),
        JSON.stringify({ config: { app: { name: 'File' } } })
      );

      const { config, files } = loadConfigFromFiles(schema);

      expect(files).toEqual([
        `./${CONFIG_NAME}.json`,
        `./${CONFIG_NAME}.json#environments.test`,
        `./${CONFIG_NAME}.test.json`
      ]);
      expect(config['APP_NAME']).toBe('File');
      expect(config['LOG_LEVEL']).toBe('silent');
    });

    test('rejects the environments of an environment specific file', () => {
      process.env.NODE_ENV = 'test';
      fs.writeFileSync(
        path.join(tempDir, `${CONFIG_NAME}.test.json`),
        JSON.stringify({ environments: { test: {} } })
      );

      expect(() => loadConfigFromFiles(schema)).toThrow(
        `allowed only in ./${CONFIG_NAME}.json`
      );
    });

    test.each([
      ['yml', 'json'],
      ['json', 'yaml'],
      ['yaml', 'yml']
    ])(
      'merges a .%s global file with a .%s environment specific one',
      (globalExtension, envExtension) => {
        process.env.NODE_ENV = 'test';
        const globalFile = `${CONFIG_NAME}.${globalExtension}`;
        const envFile = `${CONFIG_NAME}.test.${envExtension}`;
        // JSON is valid YAML too
        fs.writeFileSync(
          path.join(tempDir, globalFile),
          JSON.stringify({
            config: { app: { name: 'Global' }, log: { level: 'info' } },
            environments: { test: { log: { level: 'debug', pretty: true } } }
          })
        );
        fs.writeFileSync(
          path.join(tempDir, envFile),
          JSON.stringify({ config: { log: { level: 'silent' } } })
        );

        const { config, files } = loadConfigFromFiles(schema);

        expect(files).toEqual([
          `./${globalFile}`,
          `./${globalFile}#environments.test`,
          `./${envFile}`
        ]);
        expect(config).toEqual({
          APP_NAME: 'Global',
          LOG_LEVEL: 'silent',
          LOG_PRETTY: true
        });
      }
    );

    test('keeps the written text of a YAML number for a string key, by its schema or under its raw key', () => {
      process.env.NODE_ENV = 'test';
      fs.writeFileSync(
        path.join(tempDir, `${CONFIG_NAME}.yml`),
        [
          'config:',
          '  app: { name: 007 }',
          '  sms: { sender: +385911234567, retries: 3 }',
          'environments:',
          '  test:',
          '    server: { headers: [0042, x] }',
          ''
        ].join('\n')
      );

      const { config } = loadConfigFromFiles(schema);

      expect(config).toEqual({
        APP_NAME: '007',
        SERVER_HEADERS: ['0042', 'x'],
        [`_${CONFIG_NAME}_SMS_SENDER`]: expect.objectContaining({
          text: '+385911234567'
        }),
        [`_${CONFIG_NAME}_SMS_RETRIES`]: 3
      });
      expect(config[`_${CONFIG_NAME}_SMS_SENDER`].valueOf()).toBe(385911234567);
    });

    test.each([
      ['the global file', CONFIG_NAME],
      ['the file of the environment', `${CONFIG_NAME}.test`],
      ['the file of another environment', `${CONFIG_NAME}.prod`],
      ['the file of a custom environment', `${CONFIG_NAME}.preview`]
    ])('rejects %s in two formats', (_, name) => {
      process.env.NODE_ENV = name.endsWith('preview') ? 'preview' : 'test';
      fs.writeFileSync(path.join(tempDir, `${name}.json`), '{}');
      fs.writeFileSync(path.join(tempDir, `${name}.yml`), '');

      expect(() => loadConfigFromFiles(schema)).toThrow(
        `Only one of the config files ./${name}.json, ./${name}.yml may exist`
      );
    });
  });

  describe('loadPackageJson', () => {
    test('reads and parses the package.json from the cwd', () => {
      fs.writeFileSync(
        path.join(tempDir, 'package.json'),
        JSON.stringify({ name: 'temp-app', version: '1.2.3' })
      );

      expect(loadPackageJson()).toEqual({
        name: 'temp-app',
        version: '1.2.3'
      });
    });

    test('reads a package.json from a custom relative path', () => {
      fs.mkdirSync(path.join(tempDir, 'nested'));
      fs.writeFileSync(
        path.join(tempDir, 'nested', 'package.json'),
        JSON.stringify({ name: 'nested-app' })
      );

      expect(loadPackageJson('./nested/package.json').name).toBe('nested-app');
    });

    test('throws when the file does not exist', () => {
      expect(() => loadPackageJson()).toThrow();
    });
  });
});

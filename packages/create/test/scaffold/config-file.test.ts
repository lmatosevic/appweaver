import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import {
  findConfigFile,
  isYamlFile,
  readConfig,
  toYamlConfig,
  updateYamlValues
} from '../../scaffold/config-file';
import { ProjectFiles } from '../../scaffold/project-files';
import { ScaffoldError } from '../../scaffold/types';

describe('config-file', () => {
  let dir: string;
  let files: ProjectFiles;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-config-file-'));
    files = new ProjectFiles(dir);
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('isYamlFile', () => {
    test('tells a YAML file by its extension', () => {
      expect(isYamlFile('appweaver.yml')).toBe(true);
      expect(isYamlFile('appweaver.yaml')).toBe(true);
      expect(isYamlFile('appweaver.json')).toBe(false);
    });
  });

  describe('findConfigFile', () => {
    test.each(['appweaver.json', 'appweaver.yml', 'appweaver.yaml'])(
      'finds %s',
      (file) => {
        files.write(file, '');
        expect(findConfigFile(files)).toBe(file);
      }
    );

    test('returns undefined without a file', () => {
      expect(findConfigFile(files)).toBeUndefined();
    });

    test('rejects a project with several files', () => {
      files.write('appweaver.json', '{}');
      files.write('appweaver.yaml', '');

      expect(() => findConfigFile(files)).toThrow(
        new ScaffoldError(
          'Only one of the config files appweaver.json, appweaver.yaml may exist, delete the others.'
        )
      );
    });
  });

  describe('readConfig', () => {
    test('reads the file in its format', () => {
      files.write('appweaver.json', '{ "config": { "app": {} } }');
      files.write('appweaver.yml', 'config:\n  app: {}\n');

      expect(readConfig(files, 'appweaver.json')).toEqual({
        config: { app: {} }
      });
      expect(readConfig(files, 'appweaver.yml')).toEqual({
        config: { app: {} }
      });
    });

    test('reads an empty YAML file as an empty object', () => {
      files.write('appweaver.yml', '# Nothing yet\n');
      expect(readConfig(files, 'appweaver.yml')).toEqual({});
    });

    test.each([
      ['appweaver.json', '{ not json'],
      ['appweaver.yml', 'config: [1'],
      ['appweaver.yml', '- a list']
    ])('names the malformed file %s', (file, content) => {
      files.write(file, content);
      expect(() => readConfig(files, file)).toThrow(ScaffoldError);
      expect(() => readConfig(files, file)).toThrow(`Unable to parse ${file}`);
    });
  });

  describe('toYamlConfig', () => {
    test('turns the schema into the comment of the YAML language server', () => {
      expect(
        toYamlConfig(
          JSON.stringify({
            $schema: './appweaver.schema.json',
            config: { app: { name: 'My "app": 1' } },
            environments: { dev: {} }
          })
        )
      ).toBe(`# yaml-language-server: $schema=./appweaver.schema.json

config:
  app:
    name: 'My "app": 1'

environments:
  dev: {}
`);
    });
  });

  describe('updateYamlValues', () => {
    const content = `# The config of the app
config:
  # Read by the logs
  app:
    name: 'App' # shown to the users

  # The database
  database:
    url: "file:./app.db"
`;

    test('sets and deletes the values, keeping the comments and the quotes', () => {
      const updated = updateYamlValues(
        content,
        [
          ['config.redis.url', 'redis://${REDIS_HOST:-localhost}:6379/0'],
          ['config.database.pool', 5]
        ],
        []
      );

      expect(updated).toBe(`${content}    pool: 5
  redis:
    url: redis://\${REDIS_HOST:-localhost}:6379/0
`);
      expect(
        updateYamlValues(
          updated,
          [],
          [
            ['config.redis.url', 'redis://${REDIS_HOST:-localhost}:6379/0'],
            ['config.database.pool', 5]
          ]
        )
      ).toBe(content);
    });

    test('replaces a value, keeping its comment', () => {
      expect(
        updateYamlValues(content, [['config.app.name', 'Other']], [])
      ).toBe(content.replace("'App'", "'Other'"));
    });

    test('keeps the values changed in the project', () => {
      expect(
        updateYamlValues(content, [], [['config.database.url', 'other']])
      ).toBe(content);
    });

    test('keeps a value set again in the new state', () => {
      const values: [string, unknown][] = [
        ['config.database.url', 'file:./app.db']
      ];
      expect(updateYamlValues(content, values, values)).toBe(content);
    });

    test('keeps the formatting of a file without a change', () => {
      const compact = 'config:   {app:   {name: App}}';
      expect(updateYamlValues(compact, [['config.app.name', 'App']], [])).toBe(
        compact
      );
    });

    test('deletes the empty sections below the top level', () => {
      expect(
        updateYamlValues(
          'environments:\n  test:\n    queue:\n      provider: memory\n',
          [],
          [['environments.test.queue.provider', 'memory']]
        )
      ).toBe('environments: {}\n');
    });

    test('sets a value in an empty file and in an empty section', () => {
      expect(
        parse(updateYamlValues('', [['config.server.port', 5000]], []))
      ).toEqual({ config: { server: { port: 5000 } } });
      expect(
        parse(
          updateYamlValues(
            'config:\n  server:\n',
            [['config.server.port', 5000]],
            []
          )
        )
      ).toEqual({ config: { server: { port: 5000 } } });
    });

    test('sets a value in an alias without changing its anchor', () => {
      const updated = updateYamlValues(
        'environments:\n  dev: &dev\n    log: { level: debug }\n  test: *dev\n',
        [['environments.test.queue.provider', 'memory']],
        []
      );

      expect(parse(updated)).toEqual({
        environments: {
          dev: { log: { level: 'debug' } },
          test: { log: { level: 'debug' }, queue: { provider: 'memory' } }
        }
      });
    });
  });
});

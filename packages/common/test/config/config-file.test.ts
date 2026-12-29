import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findConfigFile, readConfigFile } from '../../config/config-file';
import { ErrorCode } from '../../errors';

describe('config-file', () => {
  let tempDir: string;
  let originalCwd: string;

  beforeEach(() => {
    originalCwd = process.cwd();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-config-file-'));
    process.chdir(tempDir);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  describe('findConfigFile', () => {
    test.each(['json', 'yml', 'yaml'])('finds a .%s file', (extension) => {
      fs.writeFileSync(`appweaver.${extension}`, '');

      expect(findConfigFile('appweaver')).toBe(`./appweaver.${extension}`);
    });

    test('returns the JSON file when none exists', () => {
      expect(findConfigFile('appweaver.dev')).toBe('./appweaver.dev.json');
    });

    test.each([
      ['json', 'yml'],
      ['json', 'yaml'],
      ['yml', 'yaml']
    ])('rejects a file in both .%s and .%s', (first, second) => {
      fs.writeFileSync(`appweaver.${first}`, '');
      fs.writeFileSync(`appweaver.${second}`, '');

      expect(() => findConfigFile('appweaver')).toThrow(
        expect.objectContaining({
          code: ErrorCode.ConfigurationInvalid,
          message: `Only one of the config files ./appweaver.${first}, ./appweaver.${second} may exist, delete the others`
        })
      );
    });
  });

  describe('readConfigFile', () => {
    test('returns null when the file does not exist', () => {
      expect(readConfigFile('./appweaver.yml')).toBeNull();
    });

    test('reads a YAML file like the JSON one', () => {
      const data = {
        config: {
          app: { name: 'App' },
          server: { port: 5000, headers: ['a', 'b'] },
          database: { url: 'postgres://${DB_USER:-app}@localhost:5432/app' }
        },
        environments: { test: { log: { sync: true } } }
      };
      fs.writeFileSync('appweaver.json', JSON.stringify(data));
      fs.writeFileSync(
        'appweaver.yml',
        `# The base config
config:
  app:
    name: App
  server:
    port: 5000
    headers: [a, b]
  database:
    url: postgres://\${DB_USER:-app}@localhost:5432/app
environments:
  test:
    log: { sync: true }
`
      );

      expect(readConfigFile('./appweaver.yml')).toEqual(data);
      expect(readConfigFile('./appweaver.json')).toEqual(data);
    });

    test('keeps the words and the dates of a YAML file as strings', () => {
      fs.writeFileSync(
        'appweaver.yaml',
        'config: { country: no, since: 2026-01-01, version: "1.0" }'
      );

      expect(readConfigFile('./appweaver.yaml')).toEqual({
        config: { country: 'no', since: '2026-01-01', version: '1.0' }
      });
    });

    test('reads the anchors and the merge keys of a YAML file', () => {
      fs.writeFileSync(
        'appweaver.yml',
        `environments:
  dev: &shared
    log: { level: debug }
    cache: { enabled: false }
  test:
    <<: *shared
    log: { level: silent }
`
      );

      expect(readConfigFile('./appweaver.yml')?.environments.test).toEqual({
        log: { level: 'silent' },
        cache: { enabled: false }
      });
    });

    test.each(['', '# Nothing yet\n'])(
      'reads an empty YAML file as an empty object',
      (content) => {
        fs.writeFileSync('appweaver.yml', content);

        expect(readConfigFile('./appweaver.yml')).toEqual({});
      }
    );

    describe('with LOG_STREAM set', () => {
      let stream: string | undefined;

      beforeEach(() => {
        stream = process.env.LOG_STREAM;
        process.env.LOG_STREAM = 'stderr';
      });

      afterEach(() => {
        if (stream === undefined) {
          delete process.env.LOG_STREAM;
        } else {
          process.env.LOG_STREAM = stream;
        }
        jest.restoreAllMocks();
      });

      // The yaml library takes LOG_STREAM, the stream of the logger, for its own debug switch
      test('reads a YAML file without printing its tokens', () => {
        const dir = jest.spyOn(console, 'dir').mockImplementation();
        fs.writeFileSync('appweaver.yml', 'config:\n  app:\n    name: App\n');

        expect(readConfigFile('./appweaver.yml')).toEqual({
          config: { app: { name: 'App' } }
        });
        expect(dir).not.toHaveBeenCalled();
        expect(process.env.LOG_STREAM).toBe('stderr');
      });

      test('keeps it after a malformed YAML file', () => {
        fs.writeFileSync('appweaver.yml', 'config: [1');

        expect(() => readConfigFile('./appweaver.yml')).toThrow();
        expect(process.env.LOG_STREAM).toBe('stderr');
      });
    });

    test.each([
      ['appweaver.json', '{ not json'],
      ['appweaver.yml', 'config: [1'],
      ['appweaver.yml', 'config: {}\nconfig: {}']
    ])('names the malformed file %s', (file, content) => {
      fs.writeFileSync(file, content);

      expect(() => readConfigFile(`./${file}`)).toThrow(
        expect.objectContaining({
          code: ErrorCode.ConfigurationInvalid,
          message: expect.stringContaining(
            `Unable to parse the config file ./${file}: `
          )
        })
      );
    });

    test.each([
      ['appweaver.json', '[]'],
      ['appweaver.yml', 'just a text']
    ])('rejects %s without an object', (file, content) => {
      fs.writeFileSync(file, content);

      expect(() => readConfigFile(`./${file}`)).toThrow(
        `The config file ./${file} must hold an object`
      );
    });
  });
});

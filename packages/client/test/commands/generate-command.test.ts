import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Prettier only ships an ESM build behind a dynamic import, which cannot be
// loaded by the CommonJS test runtime, so it is stubbed for this module.
jest.mock('prettier', () => ({
  __esModule: true,
  default: { format: jest.fn(), resolveConfig: jest.fn() }
}));

import prettier from 'prettier';
import { Command } from 'commander';
import { cliConventionViolations } from '@appweaver/testing';
import { generateCommand, parseSchema, relativePathFrom } from '../../commands';
import { typesPathOf } from '../../commands/generate-command';
import { createOpenApiSchema } from '../fixtures/openapi-schema';

describe('generate-command', () => {
  describe('generateCommand', () => {
    const generate = () => {
      const program = new Command('weaver-client');
      generateCommand(program);
      return program.commands[0];
    };

    test('follows the CLI conventions', () => {
      expect(cliConventionViolations(generate())).toEqual([]);
    });

    test('declares --no-types as a negation of the types option', () => {
      const option = generate().options.find((o) => o.long === '--no-types');

      expect(option?.negate).toBe(true);
      expect(option?.attributeName()).toBe('types');
    });

    test.each([
      ['--output-path', 'outputPath'],
      ['--types-path', 'typesPath'],
      ['--client-path', 'clientPath'],
      ['--client-name', 'clientName'],
      ['--types-only', 'typesOnly'],
      ['--client-only', 'clientOnly'],
      ['--comments', 'comments']
    ])('reads %s as the %s option', (flag, attribute) => {
      const option = generate().options.find((o) => o.long === flag);

      expect(option?.attributeName()).toBe(attribute);
    });

    describe('action', () => {
      let dir: string;

      beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weaver-client-'));
        fs.writeFileSync(
          path.join(dir, 'openapi.json'),
          JSON.stringify(createOpenApiSchema())
        );
        jest.mocked(prettier.format).mockImplementation(async (c) => c);
        jest.spyOn(console, 'log').mockImplementation();
      });

      afterEach(() => {
        jest.restoreAllMocks();
        fs.rmSync(dir, { recursive: true, force: true });
      });

      const run = async (...args: string[]) => {
        const program = new Command('weaver-client');
        generateCommand(program);
        await program.parseAsync(
          ['generate', path.join(dir, 'openapi.json'), ...args],
          { from: 'user' }
        );
      };
      const read = (name: string) =>
        fs.readFileSync(path.join(dir, name), 'utf8');

      test('writes the types into their own file the client re-exports', async () => {
        await run('-o', path.join(dir, 'client.ts'));

        expect(read('client.ts')).toContain(
          "import * as Type from './client.types';"
        );
        expect(read('client.ts')).toContain("export * from './client.types';");
        expect(read('client.types.ts')).toContain('export type paths');
        expect(read('client.types.ts')).not.toContain('/**');
      });

      test('writes a single file of the types path given as the output path, with the comments', async () => {
        const output = path.join(dir, 'client.ts');
        await run('-o', output, '--types-path', output, '--comments');

        expect(fs.existsSync(path.join(dir, 'client.types.ts'))).toBe(false);
        expect(read('client.ts')).toContain('export type paths');
        expect(read('client.ts')).toContain('export class');
        expect(read('client.ts')).toContain('/**');
      });

      test('writes the types alone to the output path', async () => {
        await run('-o', path.join(dir, 'api.ts'), '--types-only');

        expect(read('api.ts')).toContain('export type paths');
        expect(read('api.ts')).not.toContain('export class');
      });
    });
  });

  describe('typesPathOf', () => {
    test.each([
      ['./generated/client.ts', './generated/client.types.ts'],
      ['client.d.ts', 'client.types.d.ts'],
      ['client.mts', 'client.types.mts'],
      ['client', 'client.types.ts']
    ])('names the types of %s %s', (output, types) => {
      expect(typesPathOf(output)).toBe(types);
    });
  });

  describe('parseSchema', () => {
    let tempDir: string;
    let schemaFile: string;
    let originalCwd: string;

    beforeEach(() => {
      originalCwd = process.cwd();
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-schema-arg-'));
      schemaFile = path.join(tempDir, 'openapi.json');
      fs.writeFileSync(schemaFile, '{"openapi":"3.0.3"}', 'utf8');
      process.chdir(tempDir);
    });

    afterEach(() => {
      process.chdir(originalCwd);
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    test('accepts the supported URL protocols', () => {
      expect(parseSchema('https://example.com/openapi.json')).toBe(
        'https://example.com/openapi.json'
      );
      expect(parseSchema('http://localhost:3000/openapi.json')).toBe(
        'http://localhost:3000/openapi.json'
      );
      expect(parseSchema('file:///tmp/openapi.json')).toBe(
        'file:///tmp/openapi.json'
      );
    });

    test('rejects an unsupported URL protocol', () => {
      expect(() => parseSchema('ftp://example.com/openapi.json')).toThrow(
        'Unsupported schema URL protocol'
      );
    });

    test('accepts an existing absolute file path', () => {
      expect(parseSchema(schemaFile)).toBe(schemaFile);
    });

    test('accepts an existing relative file path', () => {
      expect(parseSchema('./openapi.json')).toBe('./openapi.json');
    });

    test('rejects a file path that does not exist', () => {
      expect(() => parseSchema('./missing.json')).toThrow('does not exist');
    });

    test('rejects a Windows path as a missing file rather than a bad protocol', () => {
      expect(() => parseSchema('C:\\missing\\openapi.json')).toThrow(
        'does not exist'
      );
    });
  });

  describe('relativePathFrom', () => {
    test('resolves a sibling file as an explicit relative import', () => {
      expect(relativePathFrom('./src/client.ts', './src/schema.ts')).toBe(
        './schema'
      );
    });

    test('resolves a file in a nested directory', () => {
      expect(relativePathFrom('./src/client.ts', './src/types/schema.ts')).toBe(
        './types/schema'
      );
    });

    test('resolves a file in a parent directory', () => {
      expect(relativePathFrom('./src/client/index.ts', './src/schema.ts')).toBe(
        '../schema'
      );
    });

    test('strips the .ts and .d.ts extensions', () => {
      expect(relativePathFrom('./src/client.ts', './src/schema.d.ts')).toBe(
        './schema'
      );
      expect(relativePathFrom('./src/client.ts', './src/api.ts')).toBe('./api');
    });

    test('keeps other extensions untouched', () => {
      expect(relativePathFrom('./src/client.ts', './src/schema.json')).toBe(
        './schema.json'
      );
    });

    test('always uses forward slashes', () => {
      expect(
        relativePathFrom('./src/client.ts', './src/generated/schema.ts')
      ).not.toContain(path.win32.sep);
    });

    test('returns the current directory when both paths share a directory name', () => {
      expect(relativePathFrom('./src/client.ts', './src')).toBe('.');
    });

    test('accepts absolute paths', () => {
      const clientPath = path.resolve('./src/client.ts');
      const typesPath = path.resolve('./src/schema.ts');

      expect(relativePathFrom(clientPath, typesPath)).toBe('./schema');
    });
  });
});

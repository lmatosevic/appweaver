import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Command } from 'commander';
import { configOverrides } from '@appweaver/common';
import { runScript, runTool } from '../../tooling/run-tool';
import {
  formatCommand,
  lintCommand,
  runTestsAction,
  testNodeEnv
} from '../../tooling/tooling-commands';

jest.mock('../../tooling/run-tool', () => ({
  runTool: jest.fn(async () => 0),
  runScript: jest.fn(async () => 0)
}));

const mockRunTool = runTool as jest.MockedFunction<typeof runTool>;
const mockRunScript = runScript as jest.MockedFunction<typeof runScript>;

describe('tooling-commands', () => {
  const parse = async (
    register: (program: Command) => void,
    args: string[]
  ) => {
    const program = new Command('weaver').exitOverride();
    register(program);
    await program.parseAsync(args, { from: 'user' });
  };

  const registerTest = (program: Command) =>
    runTestsAction(program.command('test'));

  afterEach(() => {
    jest.clearAllMocks();
    delete configOverrides['APP_RUNTIME'];
    process.exitCode = undefined;
  });

  describe('lintCommand', () => {
    test('lints the project by default', async () => {
      await parse(lintCommand, ['lint']);

      expect(mockRunTool).toHaveBeenCalledWith('eslint', ['.'], 'lint');
    });

    test('passes the patterns and the fix flag', async () => {
      await parse(lintCommand, ['lint', 'src/**/*.ts', '--fix']);

      expect(mockRunTool).toHaveBeenCalledWith(
        'eslint',
        ['--fix', 'src/**/*.ts'],
        'lint'
      );
    });

    test('exits with the code of ESLint', async () => {
      mockRunTool.mockResolvedValueOnce(1);

      await parse(lintCommand, ['lint']);

      expect(process.exitCode).toBe(1);
    });
  });

  describe('formatCommand', () => {
    test('writes the TypeScript files by default', async () => {
      await parse(formatCommand, ['format']);

      expect(mockRunTool).toHaveBeenCalledWith(
        'prettier',
        ['--write', './**/*.ts'],
        'format'
      );
    });

    test('checks the given patterns', async () => {
      await parse(formatCommand, ['format', 'src', '--check']);

      expect(mockRunTool).toHaveBeenCalledWith(
        'prettier',
        ['--check', 'src'],
        'format'
      );
    });
  });

  describe('runTestsAction', () => {
    test('runs the unit tests with Jest on Node', async () => {
      configOverrides['APP_RUNTIME'] = 'node';

      await parse(registerTest, ['test', '--coverage', 'a.test.ts']);

      expect(mockRunTool).toHaveBeenCalledWith(
        'jest',
        ['--coverage', 'a.test.ts'],
        'test',
        { NODE_ENV: 'test' }
      );
    });

    test('runs the end-to-end tests with their config and report', async () => {
      configOverrides['APP_RUNTIME'] = 'node';

      await parse(registerTest, ['test', '--e2e', '-w']);

      expect(mockRunTool).toHaveBeenCalledWith(
        'jest',
        ['--config', './test/e2e/jest.e2e-config.json', '--watch'],
        'test',
        { NODE_ENV: 'test', JEST_JUNIT_OUTPUT_NAME: 'e2e.xml' }
      );
    });

    test('runs the unit tests with bun test on Bun', async () => {
      configOverrides['APP_RUNTIME'] = 'bun';

      await parse(registerTest, ['test', '--coverage', '--watch']);

      expect(mockRunScript).toHaveBeenCalledWith(
        'bun',
        [
          'test',
          './test/unit',
          '--coverage',
          '--watch',
          '--reporter=junit',
          '--reporter-outfile=./reports/junit.xml'
        ],
        { NODE_ENV: 'test' }
      );
      expect(mockRunTool).not.toHaveBeenCalled();
    });

    test('runs the end-to-end tests or the patterns with bun test', async () => {
      configOverrides['APP_RUNTIME'] = 'bun';

      await parse(registerTest, ['test', '--e2e']);
      await parse(registerTest, ['test', 'test/unit/a.test.ts']);

      expect(mockRunScript.mock.calls[0][1]).toEqual([
        'test',
        './test/e2e',
        '--reporter=junit',
        '--reporter-outfile=./reports/e2e.xml'
      ]);
      expect(mockRunScript.mock.calls[1][1]?.[1]).toBe('test/unit/a.test.ts');
    });

    test('preloads the setup of the end-to-end tests of a Bun project', async () => {
      configOverrides['APP_RUNTIME'] = 'bun';
      const cwd = process.cwd();
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-e2e-'));
      fs.mkdirSync(path.join(dir, 'test', 'e2e', 'support'), {
        recursive: true
      });
      fs.writeFileSync(
        path.join(dir, 'test', 'e2e', 'support', 'preload.ts'),
        ''
      );
      process.chdir(dir);
      try {
        await parse(registerTest, ['test', '--e2e']);
      } finally {
        process.chdir(cwd);
        fs.rmSync(dir, { recursive: true, force: true });
      }

      expect(mockRunScript.mock.calls[0][1]).toEqual([
        'test',
        './test/e2e',
        '--preload',
        './test/e2e/support/preload.ts',
        '--reporter=junit',
        '--reporter-outfile=./reports/e2e.xml'
      ]);
    });
  });

  describe('testNodeEnv', () => {
    test('runs the tests in the test environment, whatever NODE_ENV the .env file sets', () => {
      expect(testNodeEnv({})).toBe('test');
      expect(testNodeEnv({ NODE_ENV: '' })).toBe('test');
    });

    test('keeps the NODE_ENV the shell set', () => {
      expect(testNodeEnv({ NODE_ENV: 'qa' })).toBe('qa');
    });
  });
});

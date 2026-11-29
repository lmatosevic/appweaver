jest.mock('@appweaver/core', () => ({
  createApp: jest.fn(async () => undefined)
}));

import { Command } from 'commander';
import { Type } from '@sinclair/typebox';
import {
  appConfig,
  configOverrides,
  configSections,
  defineConfig
} from '@appweaver/common';
import { configCommand } from '../../config';

// Defined once: the sections are registered by their path for the whole process
const section = defineConfig('commandTest', {
  /** A port. */
  PORT: Type.Integer({ default: 8080 }),
  /** A secret. */
  API_KEY: Type.Optional(Type.String())
});

/** Runs `weaver config <args>`, resolving the exit code. */
async function weaverConfig(...args: string[]): Promise<number> {
  const program = new Command('weaver');
  configCommand(program);
  return new Promise((resolve) => {
    jest
      .spyOn(process, 'exit')
      .mockImplementation(((code: number) => resolve(code)) as never);
    void program.parseAsync(['config', ...args], { from: 'user' });
  });
}

describe('config-command', () => {
  let logs: string[];
  let errors: string[];

  beforeEach(() => {
    logs = [];
    errors = [];
    jest.spyOn(console, 'log').mockImplementation((line: string) => {
      logs.push(line);
    });
    jest.spyOn(console, 'error').mockImplementation((line: string) => {
      errors.push(line);
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete configOverrides.COMMAND_TEST_API_KEY;
  });

  describe('config print --json', () => {
    test('prints the keys with their sources, the secrets hidden', async () => {
      configOverrides.COMMAND_TEST_API_KEY = 'secret';

      expect(await weaverConfig('print', '--json')).toBe(0);

      const output = JSON.parse(logs[0]);
      expect(output.environment).toBe(appConfig.ENV);
      expect(output.errors).toEqual([]);
      expect(output.keys).toContainEqual({
        key: 'COMMAND_TEST_PORT',
        value: 8080,
        source: 'default'
      });
      expect(output.keys).toContainEqual({
        key: 'COMMAND_TEST_API_KEY',
        value: '********',
        source: 'override'
      });
      expect(section.PORT).toBe(8080);
    });
  });

  describe('config check --json', () => {
    test('reports a valid config', async () => {
      expect(await weaverConfig('check', '--json')).toBe(0);
      expect(JSON.parse(logs[0])).toEqual({
        environment: appConfig.ENV,
        valid: true,
        errors: []
      });
    });

    test('reports the errors of an invalid section with exit code 1', async () => {
      // A section without the value of a required key fails to parse
      defineConfig('commandInvalid', { REQUIRED_NAME: Type.String() });
      try {
        expect(await weaverConfig('check', '--json')).toBe(1);
        const output = JSON.parse(logs[0]);
        expect(output.valid).toBe(false);
        expect(output.errors.join('\n')).toContain(
          'COMMAND_INVALID_REQUIRED_NAME'
        );
        expect(errors).toEqual([]);
      } finally {
        configSections.forEach((definition, key) => {
          if (definition.section === 'commandInvalid') {
            configSections.delete(key);
          }
        });
      }
    });
  });
});

import { detectRuntime } from '../../utils/runtime-util';

describe('detectRuntime', () => {
  const node = { node: '24.11.0' } as NodeJS.ProcessVersions;

  test.each(['bun/1.3.2 npm/? node/v24.11.0 linux x64', 'bun/1.0.0'])(
    'detects Bun by the user agent %s',
    (userAgent) => {
      expect(detectRuntime({ npm_config_user_agent: userAgent }, node)).toBe(
        'bun'
      );
    }
  );

  test.each([
    'npm/11.6.2 node/v24.11.0 linux x64 workspaces/false',
    'pnpm/10.20.0 npm/? node/v24.11.0 linux x64',
    'yarn/4.10.3 npm/? node/v24.11.0 linux x64',
    'bunyan/1.8.15 node/v24.11.0',
    'npm/11.6.2 bun/1.3.2',
    ''
  ])('detects Node by the user agent %j', (userAgent) => {
    expect(detectRuntime({ npm_config_user_agent: userAgent }, node)).toBe(
      'node'
    );
  });

  test('detects Node without a user agent', () => {
    expect(detectRuntime({}, node)).toBe('node');
  });

  test('detects Bun running the command itself, whatever the user agent', () => {
    const bun = { ...node, bun: '1.3.2' } as NodeJS.ProcessVersions;

    expect(detectRuntime({}, bun)).toBe('bun');
    expect(
      detectRuntime({ npm_config_user_agent: 'npm/11.6.2 node/v24.11.0' }, bun)
    ).toBe('bun');
  });

  test('reads the environment and the versions of the process by default', () => {
    const userAgent = process.env.npm_config_user_agent;
    try {
      process.env.npm_config_user_agent = 'bun/1.3.2 npm/? node/v24.11.0';
      expect(detectRuntime()).toBe('bun');

      process.env.npm_config_user_agent = 'npm/11.6.2 node/v24.11.0';
      expect(detectRuntime()).toBe('node');
    } finally {
      if (userAgent === undefined) {
        delete process.env.npm_config_user_agent;
      } else {
        process.env.npm_config_user_agent = userAgent;
      }
    }
  });
});

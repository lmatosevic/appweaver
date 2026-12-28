import path from 'node:path';
import { configOverrides, Runtime } from '@appweaver/common';
import { startProject } from '../../start/start-project';
import { isBunProcess, runProcess } from '../../utils';

// fkill is an ESM-only dependency of the process helper, which the tests never call
jest.mock('fkill', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('../../utils', () => ({
  ...jest.requireActual('../../utils'),
  isBunProcess: jest.fn(() => false),
  runProcess: jest.fn(async () => 0)
}));

const mockRunProcess = runProcess as jest.MockedFunction<typeof runProcess>;
const mockIsBunProcess = isBunProcess as jest.MockedFunction<
  typeof isBunProcess
>;

describe('start-project', () => {
  const mainFile = path.join('dist', 'src', 'main.js');

  afterEach(() => {
    jest.clearAllMocks();
    mockIsBunProcess.mockReturnValue(false);
    for (const key of Object.keys(configOverrides)) {
      delete configOverrides[key];
    }
  });

  describe('startProject', () => {
    test('runs the built main file with Node', async () => {
      const code = await startProject('tsconfig.build.json', false);

      expect(mockRunProcess).toHaveBeenCalledWith('node', [mainFile]);
      expect(code).toBe(0);
    });

    test('returns the exit code of an application that failed', async () => {
      mockRunProcess.mockResolvedValueOnce(1);

      expect(await startProject('tsconfig.build.json', false)).toBe(1);
    });

    test('runs the built main file with Bun in a Bun process of a Bun project', async () => {
      configOverrides.APP_RUNTIME = Runtime.Bun;
      mockIsBunProcess.mockReturnValue(true);
      mockRunProcess.mockResolvedValueOnce(3);

      const code = await startProject('tsconfig.build.json', false);

      expect(mockRunProcess).toHaveBeenCalledWith('bun', [mainFile]);
      expect(code).toBe(3);
    });

    test('runs a Bun project started with Node on Node', async () => {
      configOverrides.APP_RUNTIME = Runtime.Bun;

      await startProject('tsconfig.build.json', false);

      expect(mockRunProcess).toHaveBeenCalledWith('node', [mainFile]);
    });
  });
});

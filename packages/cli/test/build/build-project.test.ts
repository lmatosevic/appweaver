import { appConfig } from '@appweaver/common';
import { buildProject } from '../../build/build-project';
import { resolvePathAliases, rimrafPath, runProcess } from '../../utils';

jest.mock('../../utils', () => ({
  ...jest.requireActual('../../utils'),
  resolvePathAliases: jest.fn(async () => 0),
  rimrafPath: jest.fn(async () => true),
  runProcess: jest.fn(async () => 0)
}));

const mockRunProcess = runProcess as jest.MockedFunction<typeof runProcess>;
const mockRimrafPath = rimrafPath as jest.MockedFunction<typeof rimrafPath>;
const mockResolveAliases = resolvePathAliases as jest.MockedFunction<
  typeof resolvePathAliases
>;

describe('build-project', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('buildProject', () => {
    test('removes the build, compiles the project and resolves its aliases', async () => {
      const order: string[] = [];
      mockRimrafPath.mockImplementationOnce(async () => {
        order.push('clean');
        return true;
      });
      mockRunProcess.mockImplementationOnce(async () => {
        order.push('compile');
        return 0;
      });
      mockResolveAliases.mockImplementationOnce(async () => {
        order.push('aliases');
        return 2;
      });

      expect(await buildProject('tsconfig.build.json')).toBe(0);

      expect(order).toEqual(['clean', 'compile', 'aliases']);
      expect(mockRimrafPath).toHaveBeenCalledWith(appConfig.BUILD_PATH, true);
      expect(mockRunProcess).toHaveBeenCalledWith('tsc', [
        '-p',
        'tsconfig.build.json'
      ]);
      expect(mockResolveAliases).toHaveBeenCalledWith('tsconfig.build.json');
    });

    test('resolves the aliases of a project with type errors and fails', async () => {
      mockRunProcess.mockResolvedValueOnce(2);

      expect(await buildProject('tsconfig.build.json')).toBe(2);
      expect(mockResolveAliases).toHaveBeenCalledTimes(1);
    });

    test('fails when the aliases cannot be resolved', async () => {
      const error = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      mockResolveAliases.mockRejectedValue(
        new Error('compilerOptions.outDir is not set in tsconfig.build.json')
      );

      expect(await buildProject('tsconfig.build.json')).toBe(1);
      expect(error).toHaveBeenCalledWith(
        'compilerOptions.outDir is not set in tsconfig.build.json'
      );

      mockRunProcess.mockResolvedValueOnce(2);
      expect(await buildProject('tsconfig.build.json')).toBe(2);

      mockResolveAliases.mockResolvedValue(0);
      error.mockRestore();
    });
  });
});

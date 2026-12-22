const mockRunProcess = jest.fn();
const mockPrintTsconfigHint = jest.fn();

jest.mock('tsc-alias', () => ({ replaceTscAliasPaths: jest.fn() }));
jest.mock('../../utils', () => ({
  rimrafPath: jest.fn(),
  runProcess: (...args: unknown[]) => mockRunProcess(...args)
}));
jest.mock('../../upgrade/tsconfig-options', () => ({
  printTsconfigHint: (...args: unknown[]) => mockPrintTsconfigHint(...args)
}));

import { buildProject } from '../../build/build-project';

describe('build-project', () => {
  describe('buildProject', () => {
    beforeEach(() => mockPrintTsconfigHint.mockClear());

    test('compiles the project', async () => {
      mockRunProcess.mockResolvedValue(0);

      await expect(buildProject('tsconfig.build.json')).resolves.toBe(0);
      expect(mockRunProcess).toHaveBeenCalledWith('tsc', [
        '-p',
        'tsconfig.build.json'
      ]);
      expect(mockPrintTsconfigHint).not.toHaveBeenCalled();
    });

    test('hints at an outdated config when the compilation fails', async () => {
      mockRunProcess.mockResolvedValue(2);

      await expect(buildProject('tsconfig.build.json')).resolves.toBe(2);
      expect(mockPrintTsconfigHint).toHaveBeenCalledWith(process.cwd());
    });
  });
});

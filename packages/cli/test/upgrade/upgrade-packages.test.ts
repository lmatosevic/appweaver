const runProcess = jest.fn<Promise<number>, any[]>();
const isBunProcess = jest.fn<boolean, []>();

jest.mock('../../utils', () => ({
  runProcess: (...args: any[]) => runProcess(...args),
  isBunProcess: () => isBunProcess()
}));

import { upgradePackages } from '../../upgrade/upgrade-packages';

describe('upgrade-packages', () => {
  const originalRuntime = process.env.APP_RUNTIME;

  beforeEach(() => {
    runProcess.mockReset();
    runProcess.mockResolvedValue(0);
    isBunProcess.mockReset();
    isBunProcess.mockReturnValue(false);
  });

  afterEach(() => {
    if (originalRuntime === undefined) {
      delete process.env.APP_RUNTIME;
    } else {
      process.env.APP_RUNTIME = originalRuntime;
    }
    jest.resetModules();
  });

  describe('upgradePackages', () => {
    test('installs the packages with the requested version using npm', async () => {
      const status = await upgradePackages({
        '@appweaver/core': '1.2.3',
        '@appweaver/cli': '1.2.3'
      });

      expect(status).toBe(0);
      expect(runProcess).toHaveBeenCalledWith(
        'npm',
        ['install', '@appweaver/core@1.2.3', '@appweaver/cli@1.2.3'],
        { quiet: true, cwd: process.cwd() }
      );
    });

    test('supports the latest version tag', async () => {
      await upgradePackages({ '@appweaver/core': 'latest' });

      expect(runProcess).toHaveBeenCalledWith(
        'npm',
        ['install', '@appweaver/core@latest'],
        { quiet: true, cwd: process.cwd() }
      );
    });

    test('installs each package with its own version in one call', async () => {
      await upgradePackages({
        '@appweaver/core': 'latest',
        prisma: '7.9.1',
        bullmq: '5.79.1'
      });

      expect(runProcess).toHaveBeenCalledTimes(1);
      expect(runProcess).toHaveBeenCalledWith(
        'npm',
        ['install', '@appweaver/core@latest', 'prisma@7.9.1', 'bullmq@5.79.1'],
        { quiet: true, cwd: process.cwd() }
      );
    });

    test('adds the legacy peer deps flag when forced', async () => {
      await upgradePackages({ '@appweaver/core': '1.2.3' }, true);

      expect(runProcess).toHaveBeenCalledWith(
        'npm',
        ['install', '@appweaver/core@1.2.3', '--legacy-peer-deps'],
        { quiet: true, cwd: process.cwd() }
      );
    });

    describe('to a later major version', () => {
      const upgrade = (force = false) =>
        upgradePackages(
          { '@appweaver/core': '4.0.0' },
          force,
          true,
          '/projects/app',
          true
        );
      const options = { quiet: true, cwd: '/projects/app' };
      const install = [
        'npm',
        ['install', '@appweaver/core@4.0.0', '--legacy-peer-deps'],
        options
      ];

      test('installs past the installed peers, then checks the new ones', async () => {
        await expect(upgrade()).resolves.toBe(0);

        expect(runProcess.mock.calls).toEqual([
          install,
          ['npm', ['install'], options]
        ]);
      });

      test('does not check the peers when the installation fails or is forced', async () => {
        await upgrade(true);
        expect(runProcess.mock.calls).toEqual([install]);

        runProcess.mockClear();
        runProcess.mockResolvedValue(1);
        await expect(upgrade()).resolves.toBe(1);
        expect(runProcess.mock.calls).toEqual([install]);
      });

      test('fails on a conflict of the new versions', async () => {
        const error = jest.spyOn(console, 'error').mockImplementation();
        runProcess.mockResolvedValueOnce(0).mockResolvedValueOnce(1);

        await expect(upgrade()).resolves.toBe(1);
        expect(error).toHaveBeenCalledWith(
          expect.stringContaining('Run npm install to see the conflicts')
        );
        error.mockRestore();
      });
    });

    test('passes the quiet flag through to the process', async () => {
      await upgradePackages({ '@appweaver/core': '1.2.3' }, false, false);

      expect(runProcess).toHaveBeenCalledWith('npm', expect.any(Array), {
        quiet: false,
        cwd: process.cwd()
      });
    });

    test('installs in the directory of the project it is given', async () => {
      await upgradePackages(
        { '@appweaver/core': '1.2.3' },
        false,
        true,
        '/projects/app'
      );

      expect(runProcess).toHaveBeenCalledWith('npm', expect.any(Array), {
        quiet: true,
        cwd: '/projects/app'
      });
    });

    test('returns the exit code of a failed installation', async () => {
      runProcess.mockResolvedValue(1);

      await expect(
        upgradePackages({ '@appweaver/core': '1.2.3' })
      ).resolves.toBe(1);
    });

    test('runs an install without packages', async () => {
      await upgradePackages({});

      expect(runProcess).toHaveBeenCalledWith('npm', ['install'], {
        quiet: true,
        cwd: process.cwd()
      });
    });

    test('uses bun add when running the Bun runtime', async () => {
      process.env.APP_RUNTIME = 'bun';
      isBunProcess.mockReturnValue(true);
      jest.resetModules();

      const { upgradePackages: bunUpdatePackages } =
        await import('../../upgrade/upgrade-packages');
      await bunUpdatePackages({ '@appweaver/core': '1.2.3' }, true);

      expect(runProcess).toHaveBeenCalledWith(
        'bun',
        ['add', '@appweaver/core@1.2.3'],
        { quiet: true, cwd: process.cwd() }
      );
    });

    test('uses npm when the Bun runtime is configured but not running Bun', async () => {
      process.env.APP_RUNTIME = 'bun';
      isBunProcess.mockReturnValue(false);
      jest.resetModules();

      const { upgradePackages: bunUpdatePackages } =
        await import('../../upgrade/upgrade-packages');
      await bunUpdatePackages({ '@appweaver/core': '1.2.3' });

      expect(runProcess).toHaveBeenCalledWith('npm', expect.any(Array), {
        quiet: true,
        cwd: process.cwd()
      });
    });
  });
});

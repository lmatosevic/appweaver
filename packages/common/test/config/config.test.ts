import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('config', () => {
  describe('shellEnv', () => {
    const originalCwd = process.cwd();
    let tempDir: string;

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-shell-'));
      fs.writeFileSync(path.join(tempDir, '.env'), 'SHELL_ENV_TEST=dev\n');
      process.chdir(tempDir);
    });

    afterEach(() => {
      process.chdir(originalCwd);
      delete process.env.SHELL_ENV_TEST;
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    test('holds the environment before the .env files were loaded', async () => {
      await jest.isolateModulesAsync(async () => {
        const { shellEnv } = await import('../../config/config');

        expect(process.env.SHELL_ENV_TEST).toBe('dev');
        expect(shellEnv.SHELL_ENV_TEST).toBeUndefined();
        // PATH is `Path` in a Windows shell, a key process.env reads in any case and its copy does not
        const pathKey = Object.keys(shellEnv).find(
          (key) => key.toUpperCase() === 'PATH'
        )!;
        expect(shellEnv[pathKey]).toBe(process.env.PATH);
      });
    });
  });
});

import os from 'node:os';
import path from 'node:path';
import { filesystemUsage } from '../../utils/filesystem-util';

describe('filesystem-util', () => {
  describe('filesystemUsage', () => {
    test('reads the size, the free space and the space in use of a filesystem', async () => {
      const usage = await filesystemUsage(os.tmpdir());

      expect(usage.total).toBeGreaterThan(0);
      expect(usage.free).toBeGreaterThanOrEqual(0);
      expect(usage.used).toBeGreaterThanOrEqual(0);
      expect(usage.used).toBeLessThanOrEqual(usage.total);
      expect(usage.free).toBeLessThanOrEqual(usage.total);
    });

    test('rejects for a path that does not exist', async () => {
      await expect(
        filesystemUsage(path.join(os.tmpdir(), 'appweaver-missing-dir'))
      ).rejects.toThrow();
    });
  });
});

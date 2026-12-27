import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { Readable } from 'node:stream';
import { configOverrides, isMetricsSource } from '@appweaver/common';
import { testStorageContract } from '@appweaver/testing';
import { FilesystemStorage } from '../../storage/filesystem-storage';

const tempDir = path.join(
  os.tmpdir(),
  `appweaver-storage-test-${process.pid}-${Date.now()}`
);

let storage: any;

describe('FilesystemStorage', () => {
  beforeAll(async () => {
    fs.mkdirSync(tempDir, { recursive: true });

    process.env.STORAGE_PATH = tempDir;
    jest.resetModules();

    const { FilesystemStorage } =
      await import('../../storage/filesystem-storage');

    storage = new FilesystemStorage();
    await storage.onInit();
  });

  afterAll(() => {
    delete process.env.STORAGE_PATH;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  describe('store', () => {
    test('stores a file inside the storage directory', async () => {
      const fileName = await storage.store(
        'posts/1/image.png',
        Readable.from(['content'])
      );

      expect(fileName).toBe('posts/1/image.png');
      expect(
        fs.readFileSync(path.join(tempDir, 'posts/1/image.png'), 'utf8')
      ).toBe('content');
    });

    test('refuses to write outside the storage directory', async () => {
      const fileName = await storage.store(
        '../escaped.png',
        Readable.from(['content'])
      );

      expect(fileName).toBeNull();
      expect(fs.existsSync(path.join(tempDir, '..', 'escaped.png'))).toBe(
        false
      );
    });

    test('refuses to write into a reserved storage path', async () => {
      const fileName = await storage.store(
        '__keys__/private.key',
        Readable.from(['content'])
      );

      expect(fileName).toBeNull();
      expect(fs.existsSync(path.join(tempDir, '__keys__/private.key'))).toBe(
        false
      );
    });

    test('refuses an absolute file name', async () => {
      const fileName = await storage.store(
        '/etc/appweaver-test.png',
        Readable.from(['content'])
      );

      expect(fileName).toBeNull();
    });
  });

  describe('stream', () => {
    test('streams a stored file', async () => {
      const result = await storage.stream('posts/1/image.png', 0);
      expect(result?.size).toBe('content'.length);
      expect(await text(result!.stream)).toBe('content');
    });

    test('refuses to read outside the storage directory', async () => {
      expect(await storage.stream('../../etc/passwd', 0)).toBeNull();
    });

    test('refuses to read from a reserved storage path', async () => {
      fs.mkdirSync(path.join(tempDir, '__keys__'), { recursive: true });
      fs.writeFileSync(path.join(tempDir, '__keys__/private.key'), 'secret');

      expect(await storage.stream('__keys__/private.key', 0)).toBeNull();
    });
  });

  describe('exists', () => {
    test('reports paths escaping the storage directory as non existing', async () => {
      expect(await storage.exists('posts/1/image.png')).toBe(true);
      expect(await storage.exists('../escaped.png')).toBe(false);
    });

    test('reports reserved paths as non existing', async () => {
      expect(await storage.exists('__keys__/private.key')).toBe(false);
    });
  });

  describe('delete', () => {
    test('refuses to delete outside the storage directory', async () => {
      expect(await storage.delete('../escaped.png')).toBe(false);
    });

    test('refuses to delete inside a reserved storage path', async () => {
      fs.mkdirSync(path.join(tempDir, '__keys__'), { recursive: true });
      fs.writeFileSync(path.join(tempDir, '__keys__/private.key'), 'secret');

      expect(await storage.delete('__keys__/private.key')).toBe(false);
      expect(fs.existsSync(path.join(tempDir, '__keys__/private.key'))).toBe(
        true
      );
    });

    test('deletes a regular file', async () => {
      expect(await storage.delete('posts/1/image.png')).toBe(true);
      expect(fs.existsSync(path.join(tempDir, 'posts/1/image.png'))).toBe(
        false
      );
    });

    test('removes the directories the delete left empty, and only them', async () => {
      await storage.store('cleanup/a/b/file.txt', Readable.from(['data']));
      await storage.store('cleanup/kept.txt', Readable.from(['data']));
      fs.mkdirSync(path.join(tempDir, 'cleanup/a/empty-sibling/deep'), {
        recursive: true
      });
      fs.mkdirSync(path.join(tempDir, 'cleanup/other/empty'), {
        recursive: true
      });

      expect(await storage.delete('cleanup/a/b/file.txt')).toBe(true);

      expect(fs.existsSync(path.join(tempDir, 'cleanup/a/b'))).toBe(false);
      expect(
        fs.existsSync(path.join(tempDir, 'cleanup/a/empty-sibling/deep'))
      ).toBe(true);
      expect(fs.existsSync(path.join(tempDir, 'cleanup/other/empty'))).toBe(
        true
      );
      expect(fs.existsSync(path.join(tempDir, 'cleanup/kept.txt'))).toBe(true);
    });

    test('removes the parent directories up to the storage directory', async () => {
      await storage.store('chain/x/y/file.txt', Readable.from(['data']));

      expect(await storage.delete('chain/x/y/file.txt')).toBe(true);

      expect(fs.existsSync(path.join(tempDir, 'chain'))).toBe(false);
      expect(fs.existsSync(tempDir)).toBe(true);
    });
  });

  describe('concurrent store and delete', () => {
    test('stores into a directory a delete removed as empty in between', async () => {
      const open = jest
        .spyOn(fs.promises, 'open')
        .mockImplementationOnce(async () => {
          // A delete removes the directory, still empty, right before the file is opened
          fs.rmSync(path.join(tempDir, 'race'), { recursive: true });
          throw Object.assign(new Error('no directory'), { code: 'ENOENT' });
        });

      const stored = await storage.store(
        'race/new.txt',
        Readable.from(['data'])
      );
      open.mockRestore();

      expect(stored).toBe('race/new.txt');
      expect(fs.readFileSync(path.join(tempDir, 'race/new.txt'), 'utf8')).toBe(
        'data'
      );
    });

    test('gives up a directory removed again and again', async () => {
      const open = jest
        .spyOn(fs.promises, 'open')
        .mockRejectedValue(
          Object.assign(new Error('no directory'), { code: 'ENOENT' })
        );

      const stored = await storage.store(
        'gone/new.txt',
        Readable.from(['data'])
      );

      expect(open).toHaveBeenCalledTimes(3);
      open.mockRestore();
      expect(stored).toBeNull();
    });

    test('consumes the data of a file it cannot open', async () => {
      const open = jest
        .spyOn(fs.promises, 'open')
        .mockRejectedValue(
          Object.assign(new Error('denied'), { code: 'EACCES' })
        );
      const data = Readable.from(['data']);

      expect(await storage.store('denied/file.txt', data)).toBeNull();
      open.mockRestore();
      await new Promise((resolve) => setImmediate(resolve));
      expect(data.readableEnded || data.destroyed).toBe(true);
    });
  });

  describe('collectMetrics', () => {
    test('reports the filesystem of the storage directory', async () => {
      const usage = await storage.collectMetrics();

      expect(usage.total).toBeGreaterThan(0);
      expect(usage.used).toBeLessThanOrEqual(usage.total);
      expect(usage.free).toBeLessThanOrEqual(usage.total);
    });

    test('is the storage section of the system metrics', () => {
      expect(isMetricsSource(storage)).toBe(true);
      expect(storage.metricsSourceConfig()).toEqual({
        name: 'storage',
        interval: 10_000
      });
    });
  });
});

testStorageContract('FilesystemStorage', () => {
  configOverrides.STORAGE_PATH = path.join(tempDir, 'contract');
  return new FilesystemStorage();
});

afterAll(() => {
  delete configOverrides.STORAGE_PATH;
});

import { Readable } from 'node:stream';
import { configOverrides, ErrorCode } from '@appweaver/common';
import { S3Storage } from '../s3-storage';
import { FakeS3 } from './fixtures/fake-s3';

const s3 = new FakeS3('app-files');

let settings: Record<string, unknown>;

function configure(values: Record<string, unknown>): void {
  for (const key of Object.keys(configOverrides)) {
    delete configOverrides[key];
  }
  Object.assign(configOverrides, values);
}

async function read(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

describe('S3Storage', () => {
  const storages: S3Storage[] = [];

  /** A storage of the current config, closed after its test. */
  function create(values: Record<string, unknown> = {}): S3Storage {
    configure({ ...settings, ...values });
    const storage = new S3Storage();
    storages.push(storage);
    return storage;
  }

  beforeAll(async () => {
    settings = {
      STORAGE_S3_BUCKET: s3.bucket,
      STORAGE_S3_ENDPOINT: await s3.start(),
      STORAGE_S3_ACCESS_KEY_ID: 'key',
      STORAGE_S3_SECRET_ACCESS_KEY: 'secret',
      STORAGE_S3_FORCE_PATH_STYLE: true
    };
  });

  afterEach(async () => {
    await Promise.all(storages.splice(0).map((storage) => storage.onDestroy()));
    s3.reset();
    configure({});
  });

  afterAll(async () => {
    await s3.stop();
  });

  describe('constructor', () => {
    test('fails without a bucket', () => {
      expect(() => create({ STORAGE_S3_BUCKET: undefined })).toThrow(
        expect.objectContaining({ code: ErrorCode.ConfigurationInvalid })
      );
    });

    test.each(['STORAGE_S3_ACCESS_KEY_ID', 'STORAGE_S3_SECRET_ACCESS_KEY'])(
      'fails with the other key of the credentials but %s',
      (key) => {
        expect(() => create({ [key]: undefined })).toThrow(/secretAccessKey/);
      }
    );

    test('fails with a prefix outside the bucket', () => {
      expect(() => create({ STORAGE_S3_PREFIX: 'my-app/../..' })).toThrow(
        /STORAGE_S3_PREFIX/
      );
    });

    test('starts without keys, on the credentials of the environment', () => {
      expect(() =>
        create({
          STORAGE_S3_ENDPOINT: undefined,
          STORAGE_S3_ACCESS_KEY_ID: undefined,
          STORAGE_S3_SECRET_ACCESS_KEY: undefined
        })
      ).not.toThrow();
    });
  });

  describe('onInit', () => {
    test('starts on a reachable bucket', async () => {
      await expect(create().onInit()).resolves.toBeUndefined();
      expect(s3.requests).toEqual([
        expect.objectContaining({ method: 'HEAD', path: '/app-files/' })
      ]);
    });

    test('starts although the bucket cannot be reached', async () => {
      const storage = create({ STORAGE_S3_BUCKET: 'missing' });

      await expect(storage.onInit()).resolves.toBeUndefined();
    });
  });

  describe('store', () => {
    test('stores a file with its content type', async () => {
      const name = await create().store(
        'posts\\cover.png',
        Readable.from(['image']),
        { contentType: 'image/png' }
      );

      expect(name).toBe('posts/cover.png');
      expect(s3.objects.get('posts/cover.png')).toEqual({
        body: Buffer.from('image'),
        contentType: 'image/png'
      });
    });

    test('stores under the prefix, returning the name without it', async () => {
      const storage = create({ STORAGE_S3_PREFIX: '/my-app/production/' });

      const name = await storage.store('a.txt', Readable.from(['a']));

      expect(name).toBe('a.txt');
      expect([...s3.objects.keys()]).toEqual(['my-app/production/a.txt']);
      await expect(storage.exists('a.txt')).resolves.toBe(true);
    });

    test('uploads a large file in parts', async () => {
      const content = Buffer.alloc(6 * 1024 * 1024, 'x');

      const name = await create().store('large.bin', Readable.from([content]));

      expect(name).toBe('large.bin');
      expect(s3.objects.get('large.bin')!.body.equals(content)).toBe(true);
      expect(
        s3.requests.filter(({ query }) => query.has('partNumber'))
      ).toHaveLength(2);
    });

    test('stores an empty file', async () => {
      const storage = create();

      await expect(storage.store('empty.txt', Readable.from([]))).resolves.toBe(
        'empty.txt'
      );
      const content = await storage.stream('empty.txt', 0);
      expect(content?.size).toBe(0);
      await expect(read(content!.stream)).resolves.toBe('');
    });

    test.each(['../outside.txt', '__keys__/private.key'])(
      'rejects the name %s, consuming the stream',
      async (fileName) => {
        const data = Readable.from(['x']);

        await expect(create().store(fileName, data)).resolves.toBeNull();
        expect(data.readableFlowing).toBe(true);
        expect(s3.requests).toHaveLength(0);
      }
    );

    test('returns null when the service rejects the upload', async () => {
      const storage = create();
      s3.failWith = 403;

      await expect(
        storage.store('a.txt', Readable.from(['a']))
      ).resolves.toBeNull();
    });

    test('returns null when the stream fails', async () => {
      const data = new Readable({
        read() {
          this.destroy(new Error('aborted'));
        }
      });

      await expect(create().store('a.txt', data)).resolves.toBeNull();
      expect(s3.objects.size).toBe(0);
    });
  });

  describe('stream', () => {
    test('streams a range with the size of the whole file', async () => {
      const storage = create();
      await storage.store('digits.txt', Readable.from(['0123456789']));

      const content = await storage.stream('digits.txt', 4);

      expect(content?.size).toBe(10);
      await expect(read(content!.stream)).resolves.toBe('456789');
      expect(s3.requests.at(-1)!.headers.range).toBe('bytes=4-');
    });

    test('streams a range ending at the first byte', async () => {
      const storage = create();
      await storage.store('digits.txt', Readable.from(['0123456789']));

      const content = await storage.stream('digits.txt', 0, 0);

      await expect(read(content!.stream)).resolves.toBe('0');
    });

    test('requests the whole file without a range', async () => {
      const storage = create();
      await storage.store('digits.txt', Readable.from(['0123456789']));

      const content = await storage.stream('digits.txt');

      await expect(read(content!.stream)).resolves.toBe('0123456789');
      expect(s3.requests.at(-1)!.headers.range).toBeUndefined();
    });

    test('returns null for a range outside the file', async () => {
      const storage = create();
      await storage.store('digits.txt', Readable.from(['0123456789']));

      await expect(storage.stream('digits.txt', 20)).resolves.toBeNull();
    });

    test('returns null for an invalid name and a failed request', async () => {
      const storage = create();

      await expect(storage.stream('/etc/passwd', 0)).resolves.toBeNull();
      expect(s3.requests).toHaveLength(0);

      s3.failWith = 403;
      await expect(storage.stream('a.txt', 0)).resolves.toBeNull();
    });
  });

  describe('delete', () => {
    test('is true for a file that is not stored', async () => {
      await expect(create().delete('missing.txt')).resolves.toBe(true);
    });

    test('is false for an invalid name and a failed request', async () => {
      const storage = create();

      await expect(storage.delete('')).resolves.toBe(false);

      s3.failWith = 403;
      await expect(storage.delete('a.txt')).resolves.toBe(false);
    });
  });

  describe('exists', () => {
    test('is false for an invalid name and a failed request', async () => {
      const storage = create();

      await expect(storage.exists('a/../../b')).resolves.toBe(false);

      s3.failWith = 403;
      await expect(storage.exists('a.txt')).resolves.toBe(false);
    });
  });

  describe('url', () => {
    test('signs a URL the file is downloaded with', async () => {
      const storage = create({ STORAGE_S3_PREFIX: 'my-app' });
      await storage.store('docs/a.txt', Readable.from(['hello']), {
        contentType: 'text/plain'
      });

      const url = new URL((await storage.url('docs/a.txt'))!);

      expect(url.pathname).toBe('/app-files/my-app/docs/a.txt');
      expect(url.searchParams.get('X-Amz-Signature')).toBeTruthy();
      // Of the `storage.urlTtl` config, 15 minutes
      expect(url.searchParams.get('X-Amz-Expires')).toBe('900');
      const response = await fetch(url);
      expect(response.headers.get('content-type')).toBe('text/plain');
      await expect(response.text()).resolves.toBe('hello');
    });

    test.each([
      [90_500, '91'],
      [0, '1'],
      [30 * 24 * 3600 * 1000, '604800']
    ])('is valid for %d ms, within the limits', async (expiresIn, seconds) => {
      const url = new URL((await create().url('a.txt', { expiresIn }))!);

      expect(url.searchParams.get('X-Amz-Expires')).toBe(seconds);
    });

    test('is null for an invalid name, and with the signed URLs off', async () => {
      await expect(create().url('../a.txt')).resolves.toBeNull();
      await expect(
        create({ STORAGE_S3_SIGNED_URLS: false }).url('a.txt')
      ).resolves.toBeNull();
    });
  });

  describe('timeout', () => {
    test('fails the requests the service does not answer in time', async () => {
      const storage = create({ STORAGE_S3_TIMEOUT: 50 });
      s3.hang = true;

      await expect(storage.exists('a.txt')).resolves.toBe(false);
      await expect(storage.stream('a.txt', 0)).resolves.toBeNull();
      await expect(storage.delete('a.txt')).resolves.toBe(false);
      await expect(storage.checkHealth()).resolves.toMatchObject({
        success: false
      });
    });

    test('does not limit the transfer of a file once it is answered', async () => {
      const storage = create({ STORAGE_S3_TIMEOUT: 50 });
      await storage.store('digits.txt', Readable.from(['0123456789']));

      const content = await storage.stream('digits.txt', 0);
      await new Promise((resolve) => setTimeout(resolve, 150));

      await expect(read(content!.stream)).resolves.toBe('0123456789');
    });
  });

  describe('checkHealth', () => {
    test('reports a bucket that cannot be reached', async () => {
      const storage = create();
      s3.failWith = 403;

      await expect(storage.checkHealth()).resolves.toEqual({
        success: false,
        message: expect.any(String)
      });
    });
  });
});

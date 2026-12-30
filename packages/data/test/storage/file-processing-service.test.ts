import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  AudioProcessor,
  configOverrides,
  ConfigurationError,
  createLogger,
  Database,
  DatabaseError,
  ErrorCode,
  Events,
  FileError,
  ImageProcessor,
  Queue,
  RESOURCE_MODEL_TYPE,
  RESOURCE_TYPE,
  Storage,
  VideoProcessor
} from '@appweaver/common';
import { CacheService, define } from '@appweaver/core';
import { context } from '@appweaver/core/internal';
import { prismaError, resetContext } from '@appweaver/testing';
import {
  FILE_PROCESSING_QUEUE,
  FileProcessingService
} from '../../storage/file-processing-service';

const logger = createLogger('storage');

type Row = Record<string, any>;

/** Matches a row against the equality, `in` and `lt` filters the service uses. */
function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === 'OR') {
      return value.some((condition: Row) => matches(row, condition));
    }
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      if ('in' in value) {
        return value.in.includes(row[key]);
      }
      if ('not' in value) {
        return (row[key] ?? null) !== value.not;
      }
      return 'gt' in value ? row[key] > value.gt : row[key] < value.lt;
    }
    return (row[key] ?? null) === value;
  });
}

describe('file-processing-service', () => {
  let rows: Row[];
  let stored: Map<string, Buffer>;
  let files: Record<string, jest.Mock>;
  let storage: Record<string, jest.Mock>;
  let queue: { sendJob: jest.Mock; addWorker: jest.Mock };
  let queues: { get: jest.Mock };
  let cache: { invalidateCache: jest.Mock };
  let events: { emitResourceEvent: jest.Mock };
  let image: { supports: jest.Mock; process: jest.Mock };
  let tempDir: string;
  let warn: jest.SpyInstance;
  let service: FileProcessingService;

  const setFiles = (fileFields: Record<string, any>) =>
    context.resource.models.set('User', {
      name: 'User',
      config: { name: 'User', files: fileFields },
      [RESOURCE_TYPE]: RESOURCE_MODEL_TYPE
    } as any);

  const addFile = (values: Row = {}): Row => {
    const row = {
      id: rows.length + 1,
      name: `avatar-${rows.length + 1}.png`,
      originalName: 'cat.png',
      mimeType: 'image/png',
      sizeBytes: 8,
      checksum: 'uploaded',
      resourceName: 'User',
      resourceField: 'avatar',
      resourceId: '1',
      processingStatus: 'pending',
      processingError: null,
      processingAttempts: 0,
      updatedAt: new Date(),
      ...values
    };
    rows.push(row);
    stored.set(row.name, Buffer.from('uploaded'));
    return row;
  };

  /** A processor output failing with an error once it is read. */
  const failing = (error: Error) =>
    new Readable({
      read() {
        this.destroy(error);
      }
    });

  beforeEach(() => {
    resetContext();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-processing-test-'));
    configOverrides.STORAGE_PROCESSING_TEMP_DIR = tempDir;

    rows = [];
    stored = new Map();
    setFiles({ avatar: { image: { processing: 'background', maxWidth: 64 } } });

    files = {
      findFirst: jest.fn(async ({ where }: any) => {
        const row = rows.find((candidate) => matches(candidate, where));
        return row ? { ...row } : null;
      }),
      findMany: jest.fn(async ({ where, take }: any) =>
        rows
          .filter((candidate) => matches(candidate, where))
          .slice(0, take)
          .map((row) => ({ id: row.id, name: row.name }))
      ),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: rows.length + 100, ...data };
        rows.push(row);
        return row;
      }),
      deleteMany: jest.fn(async ({ where }: any) => {
        const kept = rows.filter((candidate) => !matches(candidate, where));
        const count = rows.length - kept.length;
        rows = kept;
        return { count };
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const found = rows.filter((candidate) => matches(candidate, where));
        for (const row of found) {
          for (const [key, value] of Object.entries<any>(data)) {
            row[key] = value?.increment ? row[key] + value.increment : value;
          }
          row.updatedAt = data.updatedAt ?? new Date();
        }
        return { count: found.length };
      })
    };
    define({ client: () => ({ file: files }) }, Database as any);

    storage = {
      exists: jest.fn(async (name: string) => stored.has(name)),
      stream: jest.fn(async (name: string) => {
        const content = stored.get(name);
        return content
          ? { stream: Readable.from([content]), size: content.length }
          : null;
      }),
      store: jest.fn(async (name: string, stream: Readable) => {
        const chunks: Buffer[] = [];
        for await (const chunk of stream) {
          chunks.push(chunk);
        }
        stored.set(name, Buffer.concat(chunks));
        return name;
      }),
      delete: jest.fn(async (name: string) => stored.delete(name))
    };
    define(storage, Storage as any);

    cache = { invalidateCache: jest.fn() };
    define(cache, CacheService);

    events = { emitResourceEvent: jest.fn() };
    define(events, Events as any);

    queue = { sendJob: jest.fn().mockResolvedValue({}), addWorker: jest.fn() };
    queues = { get: jest.fn().mockReturnValue(queue) };
    define(queues, Queue as any);

    image = {
      supports: jest.fn((mimeType: string) => mimeType.startsWith('image/')),
      process: jest.fn(() => Readable.from([Buffer.from('processed image')]))
    };
    define(image, ImageProcessor);

    warn = jest.spyOn(logger, 'warn').mockImplementation();
    jest.spyOn(logger, 'error').mockImplementation();

    service = new FileProcessingService();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const key of Object.keys(configOverrides)) {
      delete configOverrides[key];
    }
    const left = fs.readdirSync(tempDir);
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (left.length > 0) {
      throw new Error(`Temporary files left behind: ${left.join(', ')}`);
    }
  });

  afterAll(() => {
    resetContext();
  });

  describe('onReady', () => {
    test('processes the files of the queue when a file field is processed in the background', async () => {
      const file = addFile();

      service.onReady();
      service.onReady();

      expect(queues.get).toHaveBeenCalledWith(FILE_PROCESSING_QUEUE);
      expect(queue.addWorker).toHaveBeenCalledTimes(1);
      expect(queue.addWorker).toHaveBeenCalledWith(expect.any(Function), {
        concurrency: 2
      });

      await queue.addWorker.mock.calls[0][0]({ data: { fileId: file.id } });
      expect(file.processingStatus).toBe('ready');
    });

    test('processes the files without a cache provider', async () => {
      const file = addFile();
      context.definitions.splice(
        context.definitions.findIndex(({ name }) => name === CacheService.name),
        1
      );
      service = new FileProcessingService();

      service.onReady();
      await queue.addWorker.mock.calls[0][0]({ data: { fileId: file.id } });

      expect(file.processingStatus).toBe('ready');
    });

    test('adds no worker without a file field processed in the background', () => {
      setFiles({ avatar: { image: { maxWidth: 64 } }, voice: { audio: {} } });

      service.onReady();

      expect(queue.addWorker).not.toHaveBeenCalled();
    });

    test('adds no worker in an instance leaving the files to another one', () => {
      configOverrides.STORAGE_PROCESSING_WORKER = false;

      service.onReady();

      expect(queue.addWorker).not.toHaveBeenCalled();
    });

    test('warns once without a queue', () => {
      resetContext();
      setFiles({ avatar: { image: { processing: 'background' } } });
      define({ client: () => ({ file: files }) }, Database as any);
      define(storage, Storage as any);
      define(cache, CacheService);
      service = new FileProcessingService();

      service.onReady();

      expect(service.canDefer()).toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain('no queue provider');
    });

    describe('the processors of the instance', () => {
      let audio: { supports: jest.Mock; assertAvailable: jest.Mock };
      let video: { supports: jest.Mock; assertAvailable: jest.Mock };

      const start = (fileFields: Record<string, any>) => {
        setFiles(fileFields);
        define(audio, AudioProcessor);
        define(video, VideoProcessor);
        service = new FileProcessingService();
        service.onReady();
      };

      beforeEach(() => {
        audio = { supports: jest.fn(), assertAvailable: jest.fn() };
        video = { supports: jest.fn(), assertAvailable: jest.fn() };
      });

      test('are checked by a worker for every field they transcode', () => {
        start({ voice: { audio: {} }, intro: { video: {} } });

        expect(audio.assertAvailable).toHaveBeenCalledTimes(1);
        expect(video.assertAvailable).toHaveBeenCalledTimes(1);
      });

      test('are not checked without a field of theirs', () => {
        start({
          avatar: { image: { processing: 'background' } },
          document: {}
        });

        expect(audio.assertAvailable).not.toHaveBeenCalled();
        expect(video.assertAvailable).not.toHaveBeenCalled();
      });

      test('are not checked by an instance sending every file of theirs to the queue', () => {
        configOverrides.STORAGE_PROCESSING_WORKER = false;

        start({
          voice: { audio: { processing: 'background' } },
          intro: { video: {} }
        });

        expect(audio.assertAvailable).not.toHaveBeenCalled();
        expect(video.assertAvailable).not.toHaveBeenCalled();
      });

      test('are not checked by an instance running no worker of any queue', () => {
        configOverrides.QUEUE_WORKERS = false;

        start({
          voice: { audio: { processing: 'background' } },
          intro: { video: {} }
        });

        expect(audio.assertAvailable).not.toHaveBeenCalled();
        expect(video.assertAvailable).not.toHaveBeenCalled();
      });

      test('are checked by an instance transcoding a field in its upload', () => {
        configOverrides.STORAGE_PROCESSING_WORKER = false;

        // The audio is processed inline by default
        start({
          voice: { audio: {} },
          intro: { video: { processing: 'inline' } }
        });

        expect(audio.assertAvailable).toHaveBeenCalledTimes(1);
        expect(video.assertAvailable).toHaveBeenCalledTimes(1);
      });

      test('are checked by the default of their media type', () => {
        configOverrides.STORAGE_PROCESSING_WORKER = false;
        configOverrides.AUDIO_PROCESSING = 'background';
        configOverrides.VIDEO_PROCESSING = 'inline';

        start({ voice: { audio: {} }, intro: { video: {} } });

        expect(audio.assertAvailable).not.toHaveBeenCalled();
        expect(video.assertAvailable).toHaveBeenCalledTimes(1);
      });

      test('are checked without a queue, the files being processed in their upload', () => {
        configOverrides.STORAGE_PROCESSING_WORKER = false;
        queues.get.mockReturnValue(undefined);

        start({ intro: { video: {} } });

        expect(video.assertAvailable).toHaveBeenCalledTimes(1);
      });

      test('fail the start when they cannot run', () => {
        video.assertAvailable.mockImplementation(() => {
          throw new ConfigurationError(
            ErrorCode.ConfigurationInvalid,
            'The FFmpeg video processor cannot run'
          );
        });

        expect(() => start({ intro: { video: {} } })).toThrow(
          expect.objectContaining({ code: ErrorCode.ConfigurationInvalid })
        );
        expect(queue.addWorker).not.toHaveBeenCalled();
      });

      test('need no check of their own', () => {
        setFiles({ voice: { audio: {} }, intro: { video: {} } });
        define({ supports: jest.fn() }, AudioProcessor);
        service = new FileProcessingService();

        expect(() => service.onReady()).not.toThrow();
      });
    });
  });

  describe('hasBackgroundFields', () => {
    test('is true for a field processing its images or audio in the background', () => {
      expect(service.hasBackgroundFields()).toBe(true);

      setFiles({ voice: { audio: { processing: 'background' } } });
      expect(service.hasBackgroundFields()).toBe(true);
    });

    test('is true for a field with a video config, processed in the background by default', () => {
      setFiles({ intro: { video: {} } });
      expect(service.hasBackgroundFields()).toBe(true);

      setFiles({ intro: { video: { processing: 'inline' } } });
      expect(service.hasBackgroundFields()).toBe(false);

      configOverrides.VIDEO_PROCESSING = 'inline';
      setFiles({ intro: { video: {} } });
      expect(service.hasBackgroundFields()).toBe(false);

      setFiles({ intro: { video: { processing: 'background' } } });
      expect(service.hasBackgroundFields()).toBe(true);
    });

    test('is false without a video field, though the videos default to the background', () => {
      setFiles({ avatar: { image: {} }, intro: {} });

      expect(service.hasBackgroundFields()).toBe(false);
    });

    test('is false when every field is processed in its upload', () => {
      setFiles({ avatar: { image: { processing: 'inline' } }, document: {} });
      context.resource.models.set('Post', {
        name: 'Post',
        config: { name: 'Post' }
      } as any);

      expect(service.hasBackgroundFields()).toBe(false);
    });

    test.each(['IMAGE_PROCESSING', 'AUDIO_PROCESSING'])(
      'is true with %s set to background',
      (key) => {
        setFiles({});
        configOverrides[key] = 'background';

        expect(service.hasBackgroundFields()).toBe(true);
      }
    );
  });

  describe('canDefer', () => {
    test('is true with a queue', () => {
      expect(service.canDefer()).toBe(true);
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('enqueue', () => {
    test('sends the file to the queue with its attempts', async () => {
      configOverrides.STORAGE_PROCESSING_ATTEMPTS = 5;

      await expect(service.enqueue({ id: 7, name: 'a.png' })).resolves.toBe(
        true
      );

      expect(queue.sendJob).toHaveBeenCalledWith({ fileId: 7 }, 'process', {
        attempts: 5,
        backoff: { type: 'exponential', delay: 5000 }
      });
    });

    test('resolves to false when the queue rejects the file', async () => {
      queue.sendJob.mockRejectedValue(new Error('Queue closed'));

      await expect(service.enqueue({ id: 7, name: 'a.png' })).resolves.toBe(
        false
      );
    });
  });

  describe('process', () => {
    test('replaces the content of the file with the processed one', async () => {
      const file = addFile();

      await service.process(file.id);

      expect(image.process).toHaveBeenCalledWith(
        expect.anything(),
        'image/png',
        { processing: 'background', maxWidth: 64, maxPixels: 65_000_000 }
      );
      expect(stored.get(file.name)!.toString()).toBe('processed image');
      expect(storage.store).toHaveBeenCalledWith(file.name, expect.anything(), {
        contentType: 'image/png',
        size: 15
      });
      expect(file).toMatchObject({
        processingStatus: 'ready',
        processingError: null,
        processingAttempts: 1,
        sizeBytes: 15
      });
      expect(file.checksum).toMatch(/^[0-9a-f]{64}$/);
    });

    test('tells the listeners and the cache of the resource', async () => {
      const file = addFile();

      await service.process(file.id);

      expect(events.emitResourceEvent).toHaveBeenCalledWith('File', 'update', {
        current: expect.objectContaining({
          id: file.id,
          processingStatus: 'ready',
          sizeBytes: 15,
          url: expect.stringContaining(file.name)
        }),
        previous: expect.objectContaining({
          processingStatus: 'processing',
          sizeBytes: 8
        })
      });
      expect(
        events.emitResourceEvent.mock.calls[0][2].current
      ).not.toHaveProperty('processingAttempts');
      expect(cache.invalidateCache).toHaveBeenCalledWith('User', 'uploadFiles');
    });

    test('transcodes the audio of a field with an audio config', async () => {
      const audio = {
        supports: jest.fn().mockReturnValue(true),
        process: jest.fn(() => Readable.from([Buffer.from('transcoded')]))
      };
      define(audio, AudioProcessor);
      service = new FileProcessingService();
      setFiles({ voice: { audio: { bitrate: '64k' } } });
      const file = addFile({
        name: 'voice.mp3',
        mimeType: 'audio/mpeg',
        resourceField: 'voice'
      });

      await service.process(file.id);

      expect(audio.process).toHaveBeenCalledWith(
        expect.anything(),
        'audio/mpeg',
        { bitrate: '64k' }
      );
      expect(stored.get('voice.mp3')!.toString()).toBe('transcoded');
      expect(file.processingStatus).toBe('ready');
    });

    test.each([
      ['a file that is not pending', { processingStatus: 'ready' }],
      [
        'a file another instance is processing',
        { processingStatus: 'processing' }
      ],
      ['a file processed in its upload', { processingStatus: null }]
    ])('leaves %s as it is', async (_name, values) => {
      const file = addFile(values);

      await service.process(file.id);

      expect(image.process).not.toHaveBeenCalled();
      expect(file.processingStatus).toBe(values.processingStatus);
      expect(file.processingAttempts).toBe(0);
    });

    test('leaves a deleted file', async () => {
      await service.process(404);

      expect(storage.stream).not.toHaveBeenCalled();
    });

    test.each<[string, Row]>([
      ['a type without a processor', { mimeType: 'application/pdf' }],
      ['a field that is gone', { resourceField: 'removed' }],
      ['a file without a resource', { resourceName: null, resourceField: null }]
    ])('keeps %s as uploaded', async (_name, values) => {
      const file = addFile(values);

      await service.process(file.id);

      expect(storage.store).not.toHaveBeenCalled();
      expect(storage.delete).not.toHaveBeenCalled();
      expect(file).toMatchObject({
        processingStatus: 'ready',
        sizeBytes: 8,
        checksum: 'uploaded'
      });
      expect(cache.invalidateCache).toHaveBeenCalledTimes(
        values.resourceName === null ? 0 : 1
      );
    });

    test.each([
      [
        'a file that is not of its type',
        new FileError(ErrorCode.FileProcessingFailed, 'Not an image', {
          mimeType: 'image/png',
          reason: 'content'
        })
      ],
      [
        'a processor that cannot run',
        new ConfigurationError(ErrorCode.ConfigurationInvalid, 'No FFmpeg')
      ]
    ])('fails %s at once', async (_name, error) => {
      image.process.mockImplementation(() => failing(error));
      const file = addFile();

      await expect(service.process(file.id)).resolves.toBeUndefined();

      expect(file).toMatchObject({
        processingStatus: 'failed',
        processingError: error.message,
        processingAttempts: 1
      });
      expect(stored.get(file.name)!.toString()).toBe('uploaded');
      expect(events.emitResourceEvent).toHaveBeenCalledWith(
        'File',
        'update',
        expect.objectContaining({
          current: expect.objectContaining({ processingStatus: 'failed' })
        })
      );
    });

    test('leaves the file pending for another attempt on any other failure', async () => {
      image.process.mockImplementation(() => failing(new Error('Killed')));
      const file = addFile();

      await expect(service.process(file.id)).rejects.toThrow('Killed');

      expect(file).toMatchObject({
        processingStatus: 'pending',
        processingError: 'Killed',
        processingAttempts: 1
      });
      expect(events.emitResourceEvent).not.toHaveBeenCalled();
    });

    test('fails the file on its last attempt', async () => {
      image.process.mockImplementation(() => failing(new Error('Killed')));
      const file = addFile({ processingAttempts: 2 });

      await expect(service.process(file.id)).resolves.toBeUndefined();

      expect(file).toMatchObject({
        processingStatus: 'failed',
        processingError: 'Killed',
        processingAttempts: 3
      });
    });

    test('fails a file whose attempts all ended without an outcome', async () => {
      const file = addFile({ processingAttempts: 3 });

      await service.process(file.id);

      expect(image.process).not.toHaveBeenCalled();
      expect(file).toMatchObject({
        processingStatus: 'failed',
        processingError: 'The processing of the file did not complete'
      });
    });

    test('keeps the error of the file within its length', async () => {
      // Any value may be thrown, not only an error
      storage.stream.mockRejectedValue('x'.repeat(2000));
      const file = addFile({ processingAttempts: 2 });

      await service.process(file.id);

      expect(file.processingError).toHaveLength(1023);
    });

    test('tries again when the content cannot be read from storage', async () => {
      const file = addFile();
      stored.delete(file.name);

      await expect(service.process(file.id)).rejects.toMatchObject({
        code: ErrorCode.FileStorageError
      });

      expect(file.processingStatus).toBe('pending');
    });

    test('tries again when the processed content cannot be stored', async () => {
      storage.store.mockImplementation(async (_name: string, stream: any) => {
        stream.destroy();
        return null;
      });
      const file = addFile();

      await expect(service.process(file.id)).rejects.toMatchObject({
        code: ErrorCode.FileStorageError
      });

      expect(file.processingStatus).toBe('pending');
      expect(stored.get(file.name)!.toString()).toBe('uploaded');
    });

    test('does not write back a file deleted while it was processed', async () => {
      const file = addFile();
      image.process.mockImplementation(() => {
        rows = [];
        stored.delete(file.name);
        return Readable.from([Buffer.from('processed image')]);
      });

      await service.process(file.id);

      expect(storage.store).not.toHaveBeenCalled();
      expect(storage.delete).not.toHaveBeenCalled();
      expect(events.emitResourceEvent).not.toHaveBeenCalled();
    });

    test('removes the content of a file deleted while it was stored', async () => {
      const file = addFile();
      const store = storage.store.getMockImplementation()!;
      storage.store.mockImplementation(async (name: string, stream: any) => {
        rows = [];
        return store(name, stream);
      });

      await service.process(file.id);

      expect(storage.delete).toHaveBeenCalledWith(file.name);
      expect(stored.has(file.name)).toBe(false);
    });

    test('keeps the content of a file taken over while it was stored', async () => {
      const file = addFile();
      const store = storage.store.getMockImplementation()!;
      storage.store.mockImplementation(async (name: string, stream: any) => {
        file.processingStatus = 'pending';
        return store(name, stream);
      });

      await service.process(file.id);

      expect(storage.delete).not.toHaveBeenCalled();
      expect(file.processingStatus).toBe('pending');
    });

    test('keeps a long processing from looking stale', async () => {
      configOverrides.STORAGE_PROCESSING_STALE_AFTER = 1000;
      const file = addFile({ updatedAt: new Date(0) });
      let beats = 0;
      image.process.mockImplementation(() =>
        Readable.from(
          (async function* () {
            const claimedAt = file.updatedAt.getTime();
            while (file.updatedAt.getTime() === claimedAt) {
              await new Promise((resolve) => setTimeout(resolve, 20));
            }
            beats++;
            yield Buffer.from('processed image');
          })()
        )
      );

      await service.process(file.id);

      expect(beats).toBe(1);
      expect(file.processingStatus).toBe('ready');
    });

    test('goes on when the file being processed cannot be updated', async () => {
      configOverrides.STORAGE_PROCESSING_STALE_AFTER = 1000;
      const file = addFile();
      const updateMany = files.updateMany.getMockImplementation()!;
      image.process.mockImplementation(() =>
        Readable.from(
          (async function* () {
            files.updateMany.mockRejectedValueOnce(new Error('Database down'));
            while (!warn.mock.calls.length) {
              await new Promise((resolve) => setTimeout(resolve, 20));
            }
            files.updateMany.mockImplementation(updateMany);
            yield Buffer.from('processed image');
          })()
        )
      );

      await service.process(file.id);

      expect(warn.mock.calls[0][1]).toBe(
        'Cannot update the file being processed'
      );
      expect(file.processingStatus).toBe('ready');
    });

    test('wraps the errors of the database', async () => {
      files.updateMany.mockRejectedValue(prismaError());

      await expect(service.process(1)).rejects.toBeInstanceOf(DatabaseError);
    });
  });

  describe('recover', () => {
    const now = new Date('2026-01-18T12:00:00.000Z');
    const stale = new Date('2026-01-18T11:40:00.000Z');
    const fresh = new Date('2026-01-18T11:50:00.000Z');

    test('sends the files left pending or processing to the queue again', async () => {
      const pending = addFile({ updatedAt: stale });
      const processing = addFile({
        processingStatus: 'processing',
        updatedAt: stale
      });
      addFile({ updatedAt: fresh });
      addFile({ processingStatus: 'processing', updatedAt: fresh });
      addFile({ processingStatus: 'ready', updatedAt: stale });
      addFile({ processingStatus: 'failed', updatedAt: stale });
      addFile({ processingStatus: null, updatedAt: stale });

      await expect(service.recover(now)).resolves.toBe(2);

      expect(queue.sendJob.mock.calls.map(([data]) => data)).toEqual([
        { fileId: pending.id },
        { fileId: processing.id }
      ]);
      expect(processing.processingStatus).toBe('pending');
      // Not read again by the next run
      await expect(service.recover(now)).resolves.toBe(0);
    });

    test('reads the files in batches', async () => {
      for (let index = 0; index < 5; index++) {
        addFile({ updatedAt: stale });
      }

      await expect(service.recover(now, 2)).resolves.toBe(5);

      expect(files.findMany).toHaveBeenCalledTimes(3);
    });

    test('does not count a file another instance took, or the queue rejected', async () => {
      const taken = addFile({ updatedAt: stale });
      addFile({ updatedAt: stale });
      files.findMany.mockImplementationOnce(async () => {
        const found = rows.map((row) => ({ id: row.id, name: row.name }));
        taken.updatedAt = now;
        return found;
      });
      queue.sendJob.mockRejectedValue(new Error('Queue closed'));

      await expect(service.recover(now)).resolves.toBe(0);

      expect(queue.sendJob).toHaveBeenCalledTimes(1);
    });

    test('counts back from the current time by default', async () => {
      addFile({ updatedAt: new Date(Date.now() - 16 * 60_000) });
      addFile({ updatedAt: new Date(Date.now() - 14 * 60_000) });

      await expect(service.recover()).resolves.toBe(1);
    });
  });

  describe('retry', () => {
    test('sends a failed file to the queue again with all its attempts', async () => {
      const file = addFile({
        processingStatus: 'failed',
        processingError: 'Killed',
        processingAttempts: 3
      });

      await expect(service.retry(file.id)).resolves.toBe(true);

      expect(file).toMatchObject({
        processingStatus: 'pending',
        processingError: null,
        processingAttempts: 0
      });
      expect(queue.sendJob).toHaveBeenCalledWith(
        { fileId: file.id },
        'process',
        expect.anything()
      );
    });

    test('leaves a file that did not fail', async () => {
      const file = addFile({ processingStatus: 'ready' });

      await expect(service.retry(file.id)).resolves.toBe(false);
      await expect(service.retry(404)).resolves.toBe(false);

      expect(queue.sendJob).not.toHaveBeenCalled();
    });

    test('leaves a file another call sent first', async () => {
      const file = addFile({ processingStatus: 'failed' });
      files.findFirst.mockImplementationOnce(async () => {
        const found = { ...file };
        file.processingStatus = 'pending';
        return found;
      });

      await expect(service.retry(file.id)).resolves.toBe(false);

      expect(queue.sendJob).not.toHaveBeenCalled();
    });
  });

  describe('videos', () => {
    let video: { supports: jest.Mock; output: jest.Mock; process: jest.Mock };

    const addVideo = (values: Row = {}) =>
      addFile({
        name: 'intro-1.mp4',
        originalName: 'intro.mov',
        mimeType: 'video/quicktime',
        resourceField: 'intro',
        ...values
      });

    beforeEach(() => {
      setFiles({ intro: { video: { maxWidth: 1280 } } });
      video = {
        supports: jest.fn((mimeType: string) => mimeType.startsWith('video/')),
        output: jest
          .fn()
          .mockReturnValue({ mimeType: 'video/mp4', extension: 'mp4' }),
        process: jest.fn(() => Readable.from([Buffer.from('transcoded')]))
      };
      define(video, VideoProcessor);
      service = new FileProcessingService();
    });

    test('gives the file the type of its transcoded content', async () => {
      const file = addVideo();

      await service.process(file.id);

      expect(video.process).toHaveBeenCalledWith(
        expect.anything(),
        'video/quicktime',
        { maxWidth: 1280 }
      );
      expect(stored.get('intro-1.mp4')!.toString()).toBe('transcoded');
      expect(storage.store).toHaveBeenCalledWith(
        'intro-1.mp4',
        expect.anything(),
        { contentType: 'video/mp4', size: 10 }
      );
      expect(file).toMatchObject({
        mimeType: 'video/mp4',
        sizeBytes: 10,
        processingStatus: 'ready'
      });
      expect(events.emitResourceEvent).toHaveBeenCalledWith('File', 'update', {
        current: expect.objectContaining({
          mimeType: 'video/mp4',
          processingStatus: 'ready'
        }),
        previous: expect.objectContaining({
          mimeType: 'video/quicktime',
          processingStatus: 'processing'
        })
      });
    });

    test('keeps the type of the upload on a file that failed', async () => {
      video.process.mockReturnValue(
        failing(
          new FileError(ErrorCode.FileProcessingFailed, 'Not a video', {
            mimeType: 'video/quicktime',
            reason: 'content'
          })
        )
      );
      const file = addVideo();

      await service.process(file.id);

      expect(file).toMatchObject({
        mimeType: 'video/quicktime',
        processingStatus: 'failed',
        processingError: 'Not a video'
      });
    });

    test('keeps the upload under its own type and extension, and transcodes it again from there', async () => {
      setFiles({ intro: { video: { keepOriginal: true } } });
      const file = addVideo();

      await service.process(file.id);

      const original = rows.find((row) => row.originalOf === file.name)!;
      expect(original).toMatchObject({
        name: 'intro-1.original.mov',
        mimeType: 'video/quicktime'
      });
      expect(stored.get(original.name)!.toString()).toBe('uploaded');
      expect(file).toMatchObject({
        mimeType: 'video/mp4',
        originalFileName: 'intro-1.original.mov'
      });

      video.process.mockClear();
      await expect(service.reprocess(file.id)).resolves.toBe(true);
      await service.process(file.id);

      // By the type of the kept upload, not the one the file has now
      expect(video.process).toHaveBeenCalledWith(
        expect.anything(),
        'video/quicktime',
        { keepOriginal: true }
      );
      expect(file).toMatchObject({
        mimeType: 'video/mp4',
        processingStatus: 'ready'
      });
    });
  });

  describe('kept uploads', () => {
    /** A processor writing what it read, so the source of a file shows. */
    const echo = () =>
      image.process.mockImplementation((stream: Readable) =>
        Readable.from(
          (async function* () {
            let text = '';
            for await (const chunk of stream) {
              text += chunk;
            }
            yield Buffer.from(`processed ${text}`);
          })()
        )
      );

    beforeEach(() => {
      setFiles({
        avatar: { image: { processing: 'background', keepOriginal: true } }
      });
      echo();
    });

    test('keeps the upload as a file of its own before replacing the content', async () => {
      const file = addFile({ originalName: 'cat.png', createdById: 7 });

      await service.process(file.id);

      const original = rows.find((row) => row.originalOf === file.name)!;
      expect(original).toMatchObject({
        name: 'avatar-1.original.png',
        originalName: 'cat.png',
        mimeType: 'image/png',
        sizeBytes: 8,
        checksum: 'uploaded',
        resourceName: 'User',
        resourceField: 'avatar',
        resourceId: '1',
        createdById: 7
      });
      expect(stored.get(original.name)!.toString()).toBe('uploaded');
      expect(stored.get(file.name)!.toString()).toBe('processed uploaded');
      expect(file).toMatchObject({
        processingStatus: 'ready',
        originalFileName: original.name,
        originalFileMimeType: 'image/png',
        originalFileSizeBytes: 8,
        originalFileChecksum: 'uploaded'
      });
      expect(events.emitResourceEvent.mock.calls[0][2].current).toMatchObject({
        originalUrl: null,
        originalSizeBytes: null
      });
    });

    test('tells the listeners about the kept upload of a field exposing it', async () => {
      setFiles({
        avatar: {
          image: {
            processing: 'background',
            keepOriginal: true,
            exposeOriginal: true
          }
        }
      });
      const file = addFile();

      await service.process(file.id);

      expect(events.emitResourceEvent.mock.calls[0][2].current).toMatchObject({
        sizeBytes: 18,
        originalUrl: expect.stringMatching(/avatar-1\.original\.png$/),
        originalMimeType: 'image/png',
        originalSizeBytes: 8,
        originalChecksum: 'uploaded'
      });
    });

    test('processes another attempt from the kept upload', async () => {
      const file = addFile({ originalName: 'cat.png' });
      storage.store.mockResolvedValueOnce('avatar-1.original.png');
      stored.set('avatar-1.original.png', Buffer.from('uploaded'));
      storage.store.mockImplementationOnce(
        async (_name: string, stream: any) => {
          // The content of the file is lost while it is replaced
          stored.set(file.name, Buffer.from('cut'));
          stream.destroy();
          return null;
        }
      );

      await expect(service.process(file.id)).rejects.toMatchObject({
        code: ErrorCode.FileStorageError
      });
      await service.process(file.id);

      expect(stored.get(file.name)!.toString()).toBe('processed uploaded');
      expect(rows.filter((row) => row.originalOf)).toHaveLength(1);
      expect(file).toMatchObject({
        processingStatus: 'ready',
        processingAttempts: 2
      });
    });

    test('tries again when the kept upload of the file is gone', async () => {
      const file = addFile({ originalFileName: 'gone.original.png' });

      await expect(service.process(file.id)).rejects.toMatchObject({
        code: ErrorCode.FileNotFound,
        details: { fileName: 'gone.original.png' }
      });

      expect(file.processingStatus).toBe('pending');
    });

    test.each([
      ['read', () => storage.stream.mockResolvedValueOnce(null)],
      [
        'kept',
        () =>
          storage.store.mockImplementationOnce(
            async (_name: string, stream: any) => {
              stream.destroy();
              return null;
            }
          )
      ]
    ])('tries again when the upload cannot be %s', async (_name, fail) => {
      const file = addFile();
      fail();

      await expect(service.process(file.id)).rejects.toMatchObject({
        code: ErrorCode.FileStorageError
      });

      expect(rows).toHaveLength(1);
      expect(stored.get(file.name)!.toString()).toBe('uploaded');
      expect(file.processingStatus).toBe('pending');
    });

    test('keeps nothing when the upload cannot be recorded', async () => {
      const file = addFile();
      files.create.mockRejectedValueOnce(prismaError());

      await expect(service.process(file.id)).rejects.toBeInstanceOf(
        DatabaseError
      );

      expect([...stored.keys()]).toEqual([file.name]);
      expect(file.originalFileName).toBeUndefined();
    });

    test('keeps nothing of a file deleted meanwhile', async () => {
      const file = addFile();
      const store = storage.store.getMockImplementation()!;
      storage.store.mockImplementationOnce(
        async (name: string, stream: any) => {
          rows = [];
          stored.delete(file.name);
          return store(name, stream);
        }
      );

      await service.process(file.id);

      expect(rows).toEqual([]);
      expect(stored.size).toBe(0);
      expect(image.process).not.toHaveBeenCalled();
    });

    describe('reprocess', () => {
      test.each([null, 'ready', 'failed'])(
        'processes a file with the status %s again from its kept upload',
        async (processingStatus) => {
          const file = addFile({
            processingStatus,
            processingAttempts: 3,
            originalFileName: 'avatar-1.original.png'
          });
          addFile({
            name: 'avatar-1.original.png',
            processingStatus: null,
            originalOf: file.name
          });
          stored.set(file.name, Buffer.from('processed before'));

          await expect(service.reprocess(file.id)).resolves.toBe(true);

          expect(file).toMatchObject({
            processingStatus: 'pending',
            processingAttempts: 0
          });
          expect(queue.sendJob).toHaveBeenCalledWith(
            { fileId: file.id },
            'process',
            expect.anything()
          );

          await service.process(file.id);

          expect(stored.get(file.name)!.toString()).toBe('processed uploaded');
          expect(rows).toHaveLength(2);
        }
      );

      test('leaves a file without a kept upload, or being processed', async () => {
        const plain = addFile({ processingStatus: 'ready' });
        const busy = addFile({
          processingStatus: 'processing',
          originalFileName: 'busy.original.png'
        });

        await expect(service.reprocess(plain.id)).resolves.toBe(false);
        await expect(service.reprocess(busy.id)).resolves.toBe(false);
        await expect(service.reprocess(404)).resolves.toBe(false);

        expect(queue.sendJob).not.toHaveBeenCalled();
      });

      test('leaves every file without a queue', async () => {
        const file = addFile({
          processingStatus: 'failed',
          originalFileName: 'avatar-1.original.png'
        });
        resetContext();
        define({ client: () => ({ file: files }) }, Database as any);
        define(storage, Storage as any);
        define(cache, CacheService);
        service = new FileProcessingService();

        await expect(service.reprocess(file.id)).resolves.toBe(false);
        await expect(service.retry(file.id)).resolves.toBe(false);

        expect(file.processingStatus).toBe('failed');
      });
    });
  });
});

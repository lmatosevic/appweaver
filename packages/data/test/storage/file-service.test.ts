import { Readable } from 'node:stream';
import {
  AudioProcessor,
  configOverrides,
  ConfigurationError,
  Database,
  ErrorCode,
  ImageProcessor,
  isMetricsSource,
  RESOURCE_MODEL_TYPE,
  RESOURCE_TYPE,
  Storage,
  VideoProcessor
} from '@appweaver/common';
import { context } from '@appweaver/core/internal';
import {
  define,
  CacheService,
  currentAuthUser,
  runAsSystem
} from '@appweaver/core';
import { FileProcessingService } from '../../storage/file-processing-service';
import { FileService } from '../../storage/file-service';
import { withoutPolicies } from '../../utils/policy-util';
import {
  prismaError,
  resetContext,
  runTestsAsAnonymous
} from '@appweaver/testing';

// The policies apply to the calls of a request, not to the application's own calls
runTestsAsAnonymous();

jest.mock('@appweaver/core/context/auth-context', () => ({
  ...jest.requireActual('@appweaver/core/context/auth-context'),
  currentAuthUser: jest.fn()
}));

describe('file-service', () => {
  let storage: any;
  let dbClient: any;
  let client: any;
  let service: FileService;

  const resource = { id: 1, email: 'user@test.com' };

  const model = (files: Record<string, any>) => ({
    name: 'User',
    config: { name: 'User', files },
    [RESOURCE_TYPE]: RESOURCE_MODEL_TYPE
  });

  beforeEach(() => {
    resetContext();

    context.resource.models.set(
      'User',
      model({ avatar: { mimeType: 'application/pdf' } }) as any
    );

    storage = {
      exists: jest.fn().mockResolvedValue(false),
      store: jest.fn().mockImplementation(async (name: string, stream: any) => {
        // Drain the stream so the teed checksum branch can complete
        for await (const _ of stream);
        return name;
      }),
      delete: jest.fn().mockResolvedValue(true)
    };
    define(storage, Storage as any);

    dbClient = {
      file: {
        count: jest.fn().mockResolvedValue(0),
        delete: jest.fn().mockResolvedValue({})
      }
    };
    define({ client: () => dbClient }, Database as any);

    define(
      {
        buildCacheKey: jest.fn(),
        getCachedValue: jest.fn(),
        addToCache: jest.fn(),
        removeCachedValue: jest.fn(),
        invalidateCache: jest.fn()
      },
      CacheService
    );

    client = {
      name: 'User',
      findFirst: jest.fn().mockResolvedValue({ avatar: null }),
      update: jest.fn().mockImplementation(async ({ data }: any) => ({
        avatar: { id: 1, ...data.avatar.create }
      }))
    };

    service = new FileService();
  });

  afterAll(() => {
    resetContext();
  });

  describe('collectMetrics', () => {
    test('reports the count and the size of every stored file', async () => {
      dbClient.file.aggregate = jest.fn().mockResolvedValue({
        _count: { _all: 3 },
        _sum: { sizeBytes: 4096 }
      });

      await expect(service.collectMetrics()).resolves.toEqual({
        count: 3,
        bytes: 4096
      });
      // Every row, since the storage still holds the versions and the files of the deleted resources
      expect(dbClient.file.aggregate).toHaveBeenCalledWith({
        _count: { _all: true },
        _sum: { sizeBytes: true }
      });
    });

    test('reports no bytes without files', async () => {
      dbClient.file.aggregate = jest.fn().mockResolvedValue({
        _count: { _all: 0 },
        _sum: { sizeBytes: null }
      });

      await expect(service.collectMetrics()).resolves.toEqual({
        count: 0,
        bytes: 0
      });
    });

    test('fails with a database error', async () => {
      dbClient.file.aggregate = jest.fn().mockRejectedValue(prismaError());

      await expect(service.collectMetrics()).rejects.toMatchObject({
        code: ErrorCode.DatabaseOperationFailed
      });
    });

    test('is the files section of the system metrics, collected every minute', () => {
      expect(isMetricsSource(service)).toBe(true);
      expect(service.metricsSourceConfig()).toEqual({
        name: 'files',
        interval: 60_000
      });
    });
  });

  describe('saveBuffer', () => {
    test('rejects a content contradicting its declared type, an HTML page named a PDF', async () => {
      await expect(
        service.saveBuffer(
          'avatar',
          {
            name: 'avatar.pdf',
            mimeType: 'application/pdf',
            data: Buffer.from('<html><script>alert(1)</script>')
          },
          resource,
          client
        )
      ).rejects.toMatchObject({
        code: ErrorCode.FileUnsupportedType,
        details: { mimeType: 'application/pdf' }
      });
      expect(storage.store).not.toHaveBeenCalled();
    });

    test('stores a file without a cache provider', async () => {
      context.definitions.splice(
        context.definitions.findIndex(({ name }) => name === CacheService.name),
        1
      );
      service = new FileService();

      await service.saveBuffer(
        'avatar',
        {
          name: 'avatar.bin',
          mimeType: 'application/octet-stream',
          data: Buffer.from('%PDF-1.7')
        },
        resource,
        client
      );

      expect(storage.store).toHaveBeenCalled();
    });

    test('stores a declared octet stream with the type of its content', async () => {
      await service.saveBuffer(
        'avatar',
        {
          name: 'avatar.bin',
          mimeType: 'application/octet-stream',
          data: Buffer.from('%PDF-avatar content')
        },
        resource,
        client
      );

      expect(storage.store).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        { contentType: 'application/pdf' }
      );
    });

    test('stores the buffer and links the file to the resource field', async () => {
      const file = await service.saveBuffer(
        'avatar',
        {
          name: 'avatar.pdf',
          mimeType: 'application/pdf',
          data: Buffer.from('%PDF-avatar content')
        },
        resource,
        client
      );

      expect(storage.store).toHaveBeenCalledWith(
        expect.stringMatching(/^avatar-.+\.pdf$/),
        expect.anything(),
        { contentType: 'application/pdf' }
      );

      expect(client.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 1 },
          data: {
            avatar: {
              create: expect.objectContaining({
                originalName: 'avatar.pdf',
                mimeType: 'application/pdf',
                sizeBytes: 19,
                resourceField: 'avatar',
                resourceName: 'User',
                resourceId: '1'
              })
            }
          }
        })
      );

      // The bytes written to storage, counted while they are streamed there
      expect(file).toMatchObject({
        sizeBytes: 19,
        checksum: expect.any(String),
        url: expect.stringContaining('/avatar-')
      });
    });

    test('checks the size limit against the reported content size', async () => {
      context.resource.models.set(
        'User',
        model({
          avatar: { mimeType: 'application/pdf', maxSize: '10 B' }
        }) as any
      );

      await expect(
        service.saveBuffer(
          'avatar',
          {
            name: 'avatar.pdf',
            mimeType: 'application/pdf',
            size: 100,
            data: Buffer.from('%PDF-')
          },
          resource,
          client
        )
      ).rejects.toMatchObject({ code: ErrorCode.FileTooLarge });
    });

    test('applies the name pattern configured for the file field', async () => {
      context.resource.models.set(
        'User',
        model({
          avatar: {
            mimeType: 'application/pdf',
            namePattern: 'avatars/{resourceId}-{name}.{extension}'
          }
        }) as any
      );

      await service.saveBuffer(
        'avatar',
        {
          name: 'avatar.pdf',
          mimeType: 'application/pdf',
          data: Buffer.from('%PDF-avatar content')
        },
        resource,
        client
      );

      expect(storage.store).toHaveBeenCalledWith(
        'avatars/1-avatar.pdf',
        expect.anything(),
        { contentType: 'application/pdf' }
      );
    });

    test('rejects a file field the model does not configure', async () => {
      await expect(
        service.saveBuffer(
          'picture',
          {
            name: 'avatar.pdf',
            mimeType: 'application/pdf',
            data: Buffer.from('%PDF-avatar content')
          },
          resource,
          client
        )
      ).rejects.toMatchObject({ code: ErrorCode.FileFieldNotFound });

      expect(storage.store).not.toHaveBeenCalled();
    });

    test('rejects a media type the file field does not allow', async () => {
      await expect(
        service.saveBuffer(
          'avatar',
          {
            name: 'avatar.txt',
            mimeType: 'text/plain',
            data: Buffer.from('%PDF-avatar content')
          },
          resource,
          client
        )
      ).rejects.toMatchObject({ code: ErrorCode.FileUnsupportedType });

      expect(storage.store).not.toHaveBeenCalled();
    });

    test('removes the stored file when it exceeds the configured size limit', async () => {
      context.resource.models.set(
        'User',
        model({
          avatar: { mimeType: 'application/pdf', maxSize: '5 B' }
        }) as any
      );

      await expect(
        service.saveBuffer(
          'avatar',
          {
            name: 'avatar.pdf',
            mimeType: 'application/pdf',
            data: Buffer.from('%PDF-avatar content')
          },
          resource,
          client
        )
      ).rejects.toMatchObject({ code: ErrorCode.FileTooLarge });

      expect(storage.delete).toHaveBeenCalled();
      expect(client.update).not.toHaveBeenCalled();
    });

    describe('audio processing', () => {
      let processor: { supports: jest.Mock; process: jest.Mock };

      const audioConfig = { bitrate: '64k', channels: 1 };
      const stored = async () => {
        const chunks: Buffer[] = [];
        storage.store.mockImplementation(async (name: string, stream: any) => {
          for await (const chunk of stream) {
            chunks.push(chunk);
          }
          return name;
        });
        return () => Buffer.concat(chunks).toString();
      };
      const save = (data = Buffer.from('ID3 uploaded audio'), size?: number) =>
        service.saveBuffer(
          'voice',
          { name: 'voice.mp3', mimeType: 'audio/mpeg', data, size },
          resource,
          client
        );

      beforeEach(() => {
        context.resource.models.set(
          'User',
          model({ voice: { mimeType: 'audio/*', audio: audioConfig } }) as any
        );
        client.update.mockImplementation(async ({ data }: any) => ({
          voice: { id: 1, ...data.voice.create }
        }));

        processor = {
          supports: jest.fn().mockReturnValue(true),
          process: jest
            .fn()
            .mockImplementation(() =>
              Readable.from([Buffer.from('transcoded')])
            )
        };
        define(processor, AudioProcessor);
        service = new FileService();
      });

      test('stores the audio transcoded by the config of its field', async () => {
        const content = await stored();

        const file = await save();

        expect(processor.process).toHaveBeenCalledWith(
          expect.anything(),
          'audio/mpeg',
          audioConfig
        );
        expect(content()).toBe('transcoded');
        expect(file).toMatchObject({ mimeType: 'audio/mpeg', sizeBytes: 10 });
      });

      test('stores the audio of a field without an audio config as uploaded', async () => {
        context.resource.models.set(
          'User',
          model({ voice: { mimeType: 'audio/*' } }) as any
        );
        const content = await stored();

        await save();

        expect(processor.process).not.toHaveBeenCalled();
        expect(content()).toBe('ID3 uploaded audio');
      });

      test('stores a type the processor does not transcode as uploaded', async () => {
        processor.supports.mockReturnValue(false);
        const content = await stored();

        await save();

        expect(processor.supports).toHaveBeenCalledWith('audio/mpeg');
        expect(processor.process).not.toHaveBeenCalled();
        expect(content()).toBe('ID3 uploaded audio');
      });

      test('stores the audio as uploaded without a processor', async () => {
        resetContext();
        context.resource.models.set(
          'User',
          model({ voice: { mimeType: 'audio/*', audio: audioConfig } }) as any
        );
        define(storage, Storage as any);
        define({ client: () => dbClient }, Database as any);
        define({ invalidateCache: jest.fn() }, CacheService);
        service = new FileService();
        const content = await stored();

        await save();

        expect(content()).toBe('ID3 uploaded audio');
      });

      test('fails with the error of the processor', async () => {
        const error = new Error('Not audio');
        processor.process.mockImplementation(
          () =>
            new Readable({
              read() {
                this.destroy(error);
              }
            })
        );

        await expect(save()).rejects.toBe(error);
        expect(client.update).not.toHaveBeenCalled();
      });

      test('reports an upload over the size limit the processor fails on as too large', async () => {
        context.resource.models.set(
          'User',
          model({
            voice: { mimeType: 'audio/*', maxSize: '10 B', audio: audioConfig }
          }) as any
        );
        processor.process.mockImplementation(
          () =>
            new Readable({
              read() {
                this.destroy(new Error('Not audio'));
              }
            })
        );

        await expect(save(undefined, 100)).rejects.toMatchObject({
          code: ErrorCode.FileTooLarge,
          details: { maxSizeBytes: 10 }
        });
      });
    });

    describe('background processing', () => {
      let processor: { supports: jest.Mock; process: jest.Mock };
      let processing: { canDefer: jest.Mock; enqueue: jest.Mock };

      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const setImage = (image: Record<string, any>) =>
        context.resource.models.set(
          'User',
          model({ avatar: { mimeType: 'image/*', image } }) as any
        );
      const stored = () => {
        const chunks: Buffer[] = [];
        storage.store.mockImplementation(async (name: string, stream: any) => {
          for await (const chunk of stream) {
            chunks.push(chunk);
          }
          return name;
        });
        return () => Buffer.concat(chunks);
      };
      const save = () =>
        service.saveBuffer(
          'avatar',
          { name: 'avatar.png', mimeType: 'image/png', data: png },
          resource,
          client
        );

      beforeEach(() => {
        setImage({ maxWidth: 64, processing: 'background' });

        processor = {
          supports: jest.fn().mockReturnValue(true),
          process: jest.fn(() => Readable.from([Buffer.from('resized')]))
        };
        define(processor, ImageProcessor);
        processing = {
          canDefer: jest.fn().mockReturnValue(true),
          enqueue: jest.fn().mockResolvedValue(true)
        };
        define(processing, FileProcessingService);
        service = new FileService();
      });

      afterEach(() => {
        for (const key of Object.keys(configOverrides)) {
          delete configOverrides[key];
        }
      });

      test('stores the file as uploaded and sends it to the queue', async () => {
        const content = stored();

        const file = await save();

        expect(processor.process).not.toHaveBeenCalled();
        expect(content()).toEqual(png);
        expect(file).toMatchObject({
          processingStatus: 'pending',
          sizeBytes: png.length
        });
        expect(processing.enqueue).toHaveBeenCalledWith(file);
      });

      test('processes the file in its upload without a queue', async () => {
        processing.canDefer.mockReturnValue(false);
        const content = stored();

        const file = await save();

        expect(content().toString()).toBe('resized');
        expect(file.processingStatus).toBeUndefined();
        expect(processing.enqueue).not.toHaveBeenCalled();
      });

      test('processes the file in its upload without the processing service', async () => {
        resetContext();
        setImage({ processing: 'background' });
        define(storage, Storage as any);
        define({ client: () => dbClient }, Database as any);
        define({ invalidateCache: jest.fn() }, CacheService);
        define(processor, ImageProcessor);
        service = new FileService();
        const content = stored();

        const file = await save();

        expect(content().toString()).toBe('resized');
        expect(file.processingStatus).toBeUndefined();
      });

      test('follows the config for a field without its own mode', async () => {
        setImage({ maxWidth: 64 });
        configOverrides.IMAGE_PROCESSING = 'background';

        await expect(save()).resolves.toMatchObject({
          processingStatus: 'pending'
        });
      });

      test('processes the file of an inline field in its upload, whatever the config', async () => {
        setImage({ processing: 'inline' });
        configOverrides.IMAGE_PROCESSING = 'background';
        const content = stored();

        const file = await save();

        expect(content().toString()).toBe('resized');
        expect(file.processingStatus).toBeUndefined();
        expect(processing.canDefer).not.toHaveBeenCalled();
      });

      test('stores a file without a processor as uploaded, with no status', async () => {
        processor.supports.mockReturnValue(false);

        const file = await save();

        expect(file.processingStatus).toBeUndefined();
        expect(processing.enqueue).not.toHaveBeenCalled();
      });

      test('sends no file the database rejected', async () => {
        client.update.mockRejectedValue(new Error('Database down'));

        await expect(save()).rejects.toBeDefined();

        expect(processing.enqueue).not.toHaveBeenCalled();
      });
    });

    describe('video processing', () => {
      let processor: {
        supports: jest.Mock;
        output: jest.Mock;
        process: jest.Mock;
      };
      let processing: { canDefer: jest.Mock; enqueue: jest.Mock };

      const mov = Buffer.from('\0\0\0\x14ftypqt  uploaded video', 'latin1');
      const setVideo = (video: Record<string, any>, field = {}) =>
        context.resource.models.set(
          'User',
          model({ intro: { mimeType: 'video/*', video, ...field } }) as any
        );
      const stored = () => {
        const contents: Record<string, string> = {};
        storage.store.mockImplementation(async (name: string, stream: any) => {
          const chunks: Buffer[] = [];
          for await (const chunk of stream) {
            chunks.push(chunk);
          }
          contents[name] = Buffer.concat(chunks).toString('latin1');
          return name;
        });
        return contents;
      };
      const save = (name = 'Intro.MOV') =>
        service.saveBuffer(
          'intro',
          { name, mimeType: 'video/quicktime', data: mov },
          resource,
          client
        );

      beforeEach(() => {
        setVideo({ maxWidth: 1280, processing: 'inline' });
        client.update.mockImplementation(async ({ data }: any) => ({
          intro: { id: 1, ...data.intro.create }
        }));

        processor = {
          supports: jest.fn().mockReturnValue(true),
          output: jest
            .fn()
            .mockReturnValue({ mimeType: 'video/mp4', extension: 'mp4' }),
          process: jest.fn(() => Readable.from([Buffer.from('transcoded')]))
        };
        define(processor, VideoProcessor);
        processing = {
          canDefer: jest.fn().mockReturnValue(true),
          enqueue: jest.fn().mockResolvedValue(true)
        };
        define(processing, FileProcessingService);
        service = new FileService();
      });

      test('stores the video transcoded, under the type and the extension of its output', async () => {
        const contents = stored();

        const file = await save();

        expect(processor.output).toHaveBeenCalledWith('video/quicktime', {
          maxWidth: 1280,
          processing: 'inline'
        });
        expect(processor.process).toHaveBeenCalledWith(
          expect.anything(),
          'video/quicktime',
          { maxWidth: 1280, processing: 'inline' }
        );
        expect(file).toMatchObject({
          originalName: 'Intro.MOV',
          mimeType: 'video/mp4',
          sizeBytes: 10
        });
        expect(file.name).toMatch(/\.mp4$/);
        expect(file.processingStatus).toBeUndefined();
        expect(contents).toEqual({ [file.name]: 'transcoded' });
        expect(storage.store).toHaveBeenCalledWith(
          file.name,
          expect.anything(),
          { contentType: 'video/mp4' }
        );
      });

      test('gives the name of a pattern the extension of its output', async () => {
        setVideo(
          { processing: 'inline' },
          { namePattern: 'intros/{resourceId}.{extension}' }
        );

        await expect(save()).resolves.toMatchObject({ name: 'intros/1.mp4' });
      });

      test('stores a video waiting for its job as uploaded, already named after its output', async () => {
        setVideo({ maxWidth: 1280 });
        const contents = stored();

        const file = await save();

        expect(processor.process).not.toHaveBeenCalled();
        expect(file).toMatchObject({
          mimeType: 'video/quicktime',
          processingStatus: 'pending',
          sizeBytes: mov.length
        });
        expect(file.name).toMatch(/\.mp4$/);
        expect(contents).toEqual({ [file.name]: mov.toString('latin1') });
        expect(storage.store).toHaveBeenCalledWith(
          file.name,
          expect.anything(),
          { contentType: 'video/quicktime' }
        );
        expect(processing.enqueue).toHaveBeenCalledWith(file);
      });

      test('transcodes the video in its upload without a queue', async () => {
        setVideo({ maxWidth: 1280 });
        processing.canDefer.mockReturnValue(false);

        const file = await save();

        expect(file).toMatchObject({ mimeType: 'video/mp4' });
        expect(file.processingStatus).toBeUndefined();
        expect(processing.enqueue).not.toHaveBeenCalled();
      });

      test('keeps the upload of an inline field under its own type and extension', async () => {
        setVideo({ processing: 'inline', keepOriginal: true });
        dbClient.file.create = jest.fn().mockResolvedValue({});
        const contents = stored();
        storage.stream = jest.fn(async (name: string) => ({
          stream: Readable.from([Buffer.from(contents[name], 'latin1')]),
          size: contents[name].length
        }));

        const file = await save('intro.mov');

        const original = file.name.replace(/\.mp4$/, '.original.mov');
        expect(file).toMatchObject({
          mimeType: 'video/mp4',
          originalFileName: original
        });
        expect(contents).toEqual({
          [original]: mov.toString('latin1'),
          [file.name]: 'transcoded'
        });
        expect(storage.store).toHaveBeenCalledWith(
          original,
          expect.anything(),
          { contentType: 'video/quicktime' }
        );
        expect(dbClient.file.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            name: original,
            mimeType: 'video/quicktime',
            originalOf: file.name
          })
        });
      });

      test('stores the video of a field without a video config as uploaded', async () => {
        context.resource.models.set(
          'User',
          model({ intro: { mimeType: 'video/*' } }) as any
        );

        const file = await save('intro.mov');

        expect(processor.process).not.toHaveBeenCalled();
        expect(file).toMatchObject({ mimeType: 'video/quicktime' });
        expect(file.name).toMatch(/\.mov$/);
      });

      test('rejects the upload for a video config its processor does not take', async () => {
        processor.output.mockImplementation(() => {
          throw new ConfigurationError(
            ErrorCode.ConfigurationInvalid,
            'Invalid format'
          );
        });

        await expect(save()).rejects.toMatchObject({
          code: ErrorCode.ConfigurationInvalid
        });
        expect(storage.store).not.toHaveBeenCalled();
      });
    });

    describe('upload check', () => {
      const canCreate = jest.fn();

      const save = () =>
        service.saveBuffer(
          'avatar',
          {
            name: 'avatar.pdf',
            mimeType: 'application/pdf',
            data: Buffer.from('%PDF-avatar content')
          },
          resource,
          client
        );

      beforeEach(() => {
        context.resource.policies.set('User', {
          modelName: 'User',
          files: { avatar: { canCreate } }
        });
      });

      afterEach(() => {
        canCreate.mockReset();
      });

      test('runs with a null user for an anonymous request', async () => {
        canCreate.mockReturnValue(true);

        await save();

        expect(canCreate).toHaveBeenCalledWith(
          null,
          resource,
          expect.objectContaining({ resourceField: 'avatar' })
        );
      });

      test('denies the upload an async check rejects', async () => {
        canCreate.mockResolvedValue(false);

        await expect(save()).rejects.toMatchObject({
          code: ErrorCode.FileForbidden
        });
        expect(storage.store).not.toHaveBeenCalled();
      });

      test('is skipped with internal access', async () => {
        canCreate.mockResolvedValue(false);

        await expect(withoutPolicies(save)).resolves.toMatchObject({
          resourceField: 'avatar'
        });
        expect(canCreate).not.toHaveBeenCalled();
      });
    });
  });

  describe('deleteFile', () => {
    const canDelete = jest.fn();
    const file = {
      name: 'avatar-1.pdf',
      resourceName: 'User',
      resourceField: 'avatar',
      resourceId: '1'
    };

    const deleteFile = () =>
      service.deleteFile(file.name, 'avatar', resource, client);

    beforeEach(() => {
      dbClient.file.findFirst = jest.fn().mockResolvedValue(file);
      context.resource.policies.set('User', {
        modelName: 'User',
        files: { avatar: { canDelete } }
      });
    });

    afterEach(() => {
      canDelete.mockReset();
    });

    test('runs the delete check with a null user for an anonymous request', async () => {
      canDelete.mockReturnValue(true);

      await deleteFile();

      expect(canDelete).toHaveBeenCalledWith(null, resource, file);
      expect(storage.delete).toHaveBeenCalledWith(file.name);
    });

    test('denies the delete an async check rejects', async () => {
      canDelete.mockResolvedValue(false);

      await expect(deleteFile()).rejects.toMatchObject({
        code: ErrorCode.FileForbidden
      });
      expect(storage.delete).not.toHaveBeenCalled();
    });

    test('skips the delete check with internal access', async () => {
      canDelete.mockResolvedValue(false);

      await withoutPolicies(deleteFile);

      expect(canDelete).not.toHaveBeenCalled();
      expect(storage.delete).toHaveBeenCalledWith(file.name);
    });
  });

  describe('download', () => {
    const file = {
      name: 'avatar-1.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 3,
      resourceName: 'User',
      resourceField: 'avatar',
      resourceId: '1'
    };

    beforeEach(() => {
      context.resource.models.set('File', {
        name: 'File',
        config: { name: 'File', softDelete: true },
        [RESOURCE_TYPE]: RESOURCE_MODEL_TYPE
      } as any);
      context.resource.policies.set('User', {
        modelName: 'User',
        files: { avatar: { accessType: 'public' } }
      } as any);

      storage.stream = jest.fn().mockResolvedValue({ size: 3 });
      dbClient.file.findFirst = jest.fn().mockResolvedValue(file);
    });

    test('names the redirect after the file, not the directory of its name', async () => {
      storage.url = jest.fn().mockResolvedValue('https://cdn.test/a.pdf');
      dbClient.file.findFirst = jest
        .fn()
        .mockResolvedValue({ ...file, name: 'covers/2026/avatar-1.pdf' });

      await expect(
        service.download('covers/2026/avatar-1.pdf')
      ).resolves.toEqual(expect.objectContaining({ fileName: 'avatar-1.pdf' }));
    });

    test('returns the URL of a storage serving its files directly', async () => {
      storage.url = jest
        .fn()
        .mockResolvedValue('https://cdn.test/avatar-1.pdf');

      await expect(service.download(file.name)).resolves.toEqual({
        url: 'https://cdn.test/avatar-1.pdf',
        fileName: 'avatar-1.pdf',
        mimeType: 'application/pdf'
      });
      expect(storage.stream).not.toHaveBeenCalled();
      expect(storage.url).toHaveBeenCalledWith(file.name, {
        expiresIn: 900_000
      });
    });

    test('streams the file from a storage without URLs', async () => {
      storage.url = jest.fn().mockResolvedValue(null);

      await expect(service.download(file.name)).resolves.toMatchObject({
        content: { size: 3 },
        mimeType: 'application/pdf'
      });
    });
  });

  describe('stream', () => {
    const file = {
      name: 'avatar-1.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 3,
      resourceName: 'User',
      resourceField: 'avatar',
      resourceId: '1'
    };

    beforeEach(() => {
      context.resource.models.set('File', {
        name: 'File',
        config: { name: 'File', softDelete: true },
        [RESOURCE_TYPE]: RESOURCE_MODEL_TYPE
      } as any);
      context.resource.policies.set('User', {
        modelName: 'User',
        files: { avatar: { accessType: 'public' } }
      } as any);

      storage.stream = jest.fn().mockResolvedValue({ size: 3 });
      dbClient.file.findFirst = jest.fn().mockResolvedValue(file);
      dbClient.user = { count: jest.fn() };
    });

    test('streams a public file without looking up its resource', async () => {
      await expect(service.stream(file.name)).resolves.toMatchObject({
        mimeType: 'application/pdf'
      });
      expect(dbClient.user.count).not.toHaveBeenCalled();
    });

    test('names the stream after the file, not the directory of its name', async () => {
      dbClient.file.findFirst = jest
        .fn()
        .mockResolvedValue({ ...file, name: 'covers/2026/avatar-1.pdf' });

      await expect(service.stream('covers/2026/avatar-1.pdf')).resolves.toEqual(
        expect.objectContaining({ fileName: 'avatar-1.pdf' })
      );
    });

    test('serves only a file that is not retained for a deleted resource', async () => {
      await service.stream(file.name);

      expect(dbClient.file.findFirst).toHaveBeenCalledWith({
        where: { name: file.name, supersededAt: null, deletedAt: null }
      });
    });

    describe('protected file', () => {
      const canAccess = jest.fn();

      beforeEach(() => {
        jest.mocked(currentAuthUser).mockReturnValue({
          id: 2,
          email: 'reader@test.com',
          roles: []
        });
        context.resource.services.set('User', {
          find: jest.fn().mockResolvedValue(resource)
        } as any);
        // No access type declared, so the default one applies
        context.resource.policies.set('User', {
          modelName: 'User',
          files: { avatar: { canAccess } }
        });
      });

      afterEach(() => {
        jest.mocked(currentAuthUser).mockReset();
        canAccess.mockReset();
      });

      test('applies the custom access check by default', async () => {
        canAccess.mockReturnValue(false);

        await expect(service.stream(file.name)).rejects.toMatchObject({
          code: ErrorCode.FileForbidden
        });
        expect(canAccess).toHaveBeenCalledWith(
          expect.objectContaining({ id: 2 }),
          resource,
          file
        );
      });

      test('streams the file the custom access check allows', async () => {
        canAccess.mockReturnValue(true);

        await expect(service.stream(file.name)).resolves.toMatchObject({
          mimeType: 'application/pdf'
        });
      });

      test("streams it for the application's own call, outside of a request", async () => {
        jest.mocked(currentAuthUser).mockReturnValue(undefined);
        canAccess.mockReturnValue(false);

        await expect(
          runAsSystem(() => service.stream(file.name))
        ).resolves.toMatchObject({
          mimeType: 'application/pdf'
        });
        expect(canAccess).not.toHaveBeenCalled();
      });

      test('denies an anonymous request', async () => {
        jest.mocked(currentAuthUser).mockReturnValue(undefined);

        await expect(service.stream(file.name)).rejects.toMatchObject({
          code: ErrorCode.FileForbidden
        });
      });
    });

    test.each(['pending', 'processing', 'failed'] as const)(
      'does not serve a file whose processing is %s',
      async (processingStatus) => {
        dbClient.file.findFirst.mockResolvedValue({
          ...file,
          processingStatus
        });

        await expect(service.stream(file.name)).rejects.toMatchObject({
          code: ErrorCode.FileNotReady,
          details: { fileName: file.name, processingStatus }
        });
        await expect(service.download(file.name)).rejects.toMatchObject({
          code: ErrorCode.FileNotReady
        });
        expect(storage.stream).not.toHaveBeenCalled();
      }
    );

    test('serves a file once it is processed', async () => {
      dbClient.file.findFirst.mockResolvedValue({
        ...file,
        processingStatus: 'ready'
      });

      await expect(service.stream(file.name)).resolves.toMatchObject({
        mimeType: 'application/pdf'
      });
    });

    test('checks the access before the processing of the file', async () => {
      context.resource.policies.set('User', {
        modelName: 'User',
        files: { avatar: { accessType: 'private' } }
      } as any);
      dbClient.file.findFirst.mockResolvedValue({
        ...file,
        processingStatus: 'pending'
      });

      await expect(service.stream(file.name)).rejects.toMatchObject({
        code: ErrorCode.FileForbidden
      });
    });

    test('responds to a retained file as to a missing one', async () => {
      dbClient.file.findFirst.mockResolvedValue(null);

      await expect(service.stream(file.name)).rejects.toMatchObject({
        code: ErrorCode.FileNotFound
      });
      expect(storage.stream).not.toHaveBeenCalled();
    });
  });

  describe('deleteResourcesFiles', () => {
    test('deletes the files of every given resource', async () => {
      dbClient.file.findMany = jest
        .fn()
        .mockResolvedValue([{ name: 'a.pdf', resourceId: '1' }]);

      const files = await service.deleteResourcesFiles('User', [1, 2]);

      expect(dbClient.file.findMany).toHaveBeenCalledWith({
        where: {
          resourceName: 'User',
          resourceId: { in: ['1', '2'] },
          resourceField: { in: ['avatar'] },
          originalOf: null
        }
      });
      expect(storage.delete).toHaveBeenCalledWith('a.pdf');
      expect(files).toEqual([{ name: 'a.pdf', resourceId: '1' }]);
    });

    test('deletes only the files a soft delete removes', async () => {
      context.resource.models.set(
        'User',
        model({
          avatar: {},
          document: { onResourceSoftDeleted: 'delete' },
          badge: { onResourceDeleted: 'keep', onResourceSoftDeleted: 'delete' }
        }) as any
      );
      dbClient.file.findMany = jest.fn().mockResolvedValue([]);

      await service.deleteResourcesFiles('User', [1], true);

      expect(dbClient.file.findMany).toHaveBeenCalledWith({
        where: {
          resourceName: 'User',
          resourceId: { in: ['1'] },
          resourceField: { in: ['document', 'badge'] },
          originalOf: null
        }
      });
    });

    test('keeps the files of a field that opts out of a delete', async () => {
      context.resource.models.set(
        'User',
        model({
          avatar: {},
          badge: { onResourceDeleted: 'keep', onResourceSoftDeleted: 'delete' }
        }) as any
      );
      dbClient.file.findMany = jest.fn().mockResolvedValue([]);

      await service.deleteResourcesFiles('User', [1]);

      expect(
        dbClient.file.findMany.mock.calls[0][0].where.resourceField
      ).toEqual({ in: ['avatar'] });
    });

    test('skips the lookup without resources to clean up', async () => {
      dbClient.file.findMany = jest.fn();

      await expect(service.deleteResourcesFiles('User', [])).resolves.toEqual(
        []
      );
      expect(dbClient.file.findMany).not.toHaveBeenCalled();
    });
  });
});

describe('file-service versions', () => {
  type Row = Record<string, any>;

  let rows: Row[];
  let nextId: number;
  let stored: Map<string, string>;
  // The resource, with the foreign keys of its single file fields
  let owner: { id: number; gallery: number[]; [key: string]: any };
  let storage: any;
  let users: any;
  let service: FileService;

  const resource = { id: 1 };
  const other = { id: 2 };

  const matches = (row: Row, where: Row = {}): boolean =>
    Object.entries(where).every(([key, value]) => {
      if (key === 'OR') {
        return (value as Row[]).some((condition) => matches(row, condition));
      }
      if (value && typeof value === 'object' && !(value instanceof Date)) {
        if ('lt' in value) {
          return row[key] != null && row[key] < value.lt;
        }
        if ('gt' in value) {
          return row[key] != null && row[key] > value.gt;
        }
        if ('in' in value) {
          return value.in.includes(row[key]);
        }
      }
      return (row[key] ?? null) === value;
    });

  const byId = (id: number | null) => rows.find((row) => row.id === id) ?? null;

  const files = {
    findFirst: jest.fn(
      async ({ where }: Row) => rows.find((row) => matches(row, where)) ?? null
    ),
    findMany: jest.fn(async ({ where, orderBy, take }: Row) => {
      const found = rows.filter((row) => matches(row, where));
      const sorted = orderBy?.id
        ? found.sort((a, b) => a.id - b.id)
        : orderBy
          ? found.sort((a, b) => b.version - a.version)
          : found;
      return sorted.slice(0, take);
    }),
    count: jest.fn(
      async ({ where }: Row) => rows.filter((row) => matches(row, where)).length
    ),
    create: jest.fn(async ({ data }: Row) => {
      const row = { id: nextId++, version: 1, supersededAt: null, ...data };
      rows.push(row);
      return row;
    }),
    update: jest.fn(async ({ where, data }: Row) => {
      const row = rows.find((candidate) => matches(candidate, where))!;
      return Object.assign(row, data);
    }),
    delete: jest.fn(async ({ where }: Row) => {
      const row = rows.find((candidate) => matches(candidate, where));
      if (!row) {
        throw new Error('Record not found');
      }
      rows = rows.filter((candidate) => candidate !== row);
      // The foreign key of a single field is set to null, like the relation
      for (const key of ['avatarId', 'documentId', 'photoId']) {
        if (owner[key] === row.id) {
          owner[key] = null;
        }
      }
      owner.gallery = owner.gallery.filter((id) => id !== row.id);
      return row;
    })
  };

  const withFiles = () => ({
    ...owner,
    avatar: byId(owner.avatarId),
    document: byId(owner.documentId),
    photo: byId(owner.photoId),
    gallery: owner.gallery.map(byId)
  });

  const relate = (field: string, op: Row) => {
    if (op.create) {
      const row = {
        id: nextId++,
        version: 1,
        lineageId: null,
        supersededAt: null,
        deletedAt: null,
        ...op.create
      };
      rows.push(row);
      if (field === 'gallery') {
        owner.gallery.push(row.id);
      } else {
        owner[`${field}Id`] = row.id;
      }
    }
    if (op.disconnect) {
      owner.gallery = owner.gallery.filter((id) => id !== op.disconnect.id);
    }
    if (op.connect) {
      if (field === 'gallery') {
        owner.gallery.push(op.connect.id);
      } else {
        owner[`${field}Id`] = op.connect.id;
      }
    }
  };

  const textFile = (fieldname: string, content: string) => ({
    type: 'file' as const,
    fieldname,
    filename: `${content}.txt`,
    encoding: '7bit',
    mimetype: 'text/plain',
    file: Object.assign(Readable.from([Buffer.from(content)]), {
      bytesRead: content.length,
      truncated: false
    })
  });

  const replacePart = (fieldname: string, value: string) => ({
    type: 'field' as const,
    fieldname: `${fieldname}:replace`,
    value
  });

  async function* partsOf(...parts: any[]) {
    yield* parts;
  }

  const save = (field: string, content: string, replace?: string) =>
    service.saveBuffer(
      field,
      {
        name: `${content}.txt`,
        mimeType: 'text/plain',
        data: Buffer.from(content)
      },
      resource,
      users,
      replace
    );

  const setFiles = (files: Record<string, any>) =>
    context.resource.models.set('User', {
      name: 'User',
      config: { name: 'User', files },
      [RESOURCE_TYPE]: RESOURCE_MODEL_TYPE
    } as any);

  beforeEach(() => {
    resetContext();
    configOverrides.STORAGE_VERSIONS_ENABLED = true;

    rows = [];
    nextId = 1;
    stored = new Map();
    owner = {
      id: 1,
      avatarId: null,
      documentId: null,
      photoId: null,
      gallery: []
    };

    setFiles({
      avatar: { mimeType: 'text/plain' },
      gallery: { mimeType: 'text/plain', array: true, maxCount: 2 },
      document: { mimeType: 'text/plain', versions: false }
    });
    context.resource.policies.set('User', {
      modelName: 'User',
      files: {
        avatar: { accessType: 'public' },
        gallery: { accessType: 'public' },
        document: { accessType: 'public' }
      }
    } as any);

    storage = {
      exists: jest.fn(async (name: string) => stored.has(name)),
      store: jest.fn(async (name: string, stream: any) => {
        const chunks: Buffer[] = [];
        for await (const chunk of stream) {
          chunks.push(Buffer.from(chunk));
        }
        stored.set(name, Buffer.concat(chunks).toString());
        return name;
      }),
      delete: jest.fn(async (name: string) => stored.delete(name)),
      url: jest.fn().mockResolvedValue(undefined),
      stream: jest.fn(async (name: string) => ({
        size: stored.get(name)?.length ?? 0,
        stream: Readable.from([stored.get(name) ?? ''])
      }))
    };
    define(storage, Storage as any);

    users = {
      name: 'User',
      findFirst: jest.fn(async () => withFiles()),
      update: jest.fn(async ({ data }: Row) => {
        for (const [field, op] of Object.entries(data)) {
          relate(field, op as Row);
        }
        return withFiles();
      })
    };
    const dbClient = { file: files, user: users };
    define(
      {
        client: () => dbClient,
        transaction: (fn: (tx: unknown) => unknown) => fn(dbClient)
      },
      Database as any
    );

    define(
      {
        buildCacheKey: jest.fn(),
        getCachedValue: jest.fn(),
        addToCache: jest.fn(),
        removeCachedValue: jest.fn(),
        invalidateCache: jest.fn()
      },
      CacheService
    );

    service = new FileService();
  });

  let afterRestore: (() => void) | undefined;

  afterEach(() => {
    afterRestore?.();
    afterRestore = undefined;
    for (const key of Object.keys(configOverrides)) {
      delete configOverrides[key];
    }
    jest.useRealTimers();
  });

  afterAll(() => {
    resetContext();
  });

  describe('saving', () => {
    test('keeps the replaced file of a single field as its previous version', async () => {
      const first = await save('avatar', 'first');
      const second = await save('avatar', 'second');

      expect(first.version).toBe(1);
      expect(second).toMatchObject({ version: 2, lineageId: String(first.id) });
      expect(byId(first.id)?.supersededAt).toBeInstanceOf(Date);
      expect(owner.avatarId).toBe(second.id);
      expect(stored.get(first.name)).toBe('first');
    });

    test('numbers every version of a file after its first one', async () => {
      const first = await save('avatar', 'first');
      await save('avatar', 'second');
      const third = await save('avatar', 'third');

      expect(third).toMatchObject({ version: 3, lineageId: String(first.id) });
    });

    test('replaces the named file of an array field', async () => {
      const [a] = await service.saveFiles(
        partsOf(textFile('gallery', 'a1'), textFile('gallery', 'b1')),
        resource,
        users
      );

      const [replaced] = await service.saveFiles(
        partsOf(replacePart('gallery', a.name), textFile('gallery', 'a2')),
        resource,
        users
      );

      expect(replaced.version).toBe(2);
      expect(owner.gallery).toHaveLength(2);
      expect(owner.gallery).not.toContain(a.id);
      expect(owner.gallery).toContain(replaced.id);
    });

    test('rejects a replace of a file the array field does not have', async () => {
      await expect(
        service.saveFiles(
          partsOf(
            replacePart('gallery', 'missing.txt'),
            textFile('gallery', 'a')
          ),
          resource,
          users
        )
      ).rejects.toMatchObject({ code: ErrorCode.FileUploadFailed });
      expect(rows).toHaveLength(0);
    });

    test('rejects a replace of another file of a single field', async () => {
      await save('avatar', 'first');

      await expect(save('avatar', 'second', 'other.txt')).rejects.toMatchObject(
        { code: ErrorCode.FileReplaceTargetInvalid }
      );
    });

    test('rejects a replace naming no file after it, or a file twice', async () => {
      const a = await save('gallery', 'a');

      for (const parts of [
        partsOf(replacePart('gallery', a.name)),
        partsOf(
          replacePart('gallery', a.name),
          replacePart('gallery', a.name),
          textFile('gallery', 'a2')
        )
      ]) {
        const error = await service
          .saveFiles(parts, resource, users)
          .catch((e) => e);
        expect(error.code).toBe(ErrorCode.FileUploadFailed);
        expect(error.details.errors[0].code).toBe(
          ErrorCode.FileReplaceTargetInvalid
        );
      }
    });

    test('restores the replaced files of a failed upload', async () => {
      const a = await save('gallery', 'a1');

      await expect(
        service.saveFiles(
          partsOf(replacePart('gallery', a.name), textFile('gallery', 'a2'), {
            ...textFile('gallery', 'img'),
            mimetype: 'image/png'
          }),
          resource,
          users
        )
      ).rejects.toMatchObject({ code: ErrorCode.FileUploadFailed });

      expect(rows).toEqual([expect.objectContaining({ id: a.id })]);
      expect(byId(a.id)?.supersededAt).toBeNull();
      expect(owner.gallery).toEqual([a.id]);
    });

    test('saves a multipart file as a new version of the named one', async () => {
      const a = await save('gallery', 'a1');

      const replaced = await service.saveFile(
        textFile('gallery', 'a2'),
        resource,
        users,
        a.name
      );

      expect(replaced).toMatchObject({ version: 2, lineageId: String(a.id) });
    });

    test('fails a replace on a database error', async () => {
      const a = await save('gallery', 'a1');
      files.findFirst.mockRejectedValueOnce(new Error('Database down'));

      await expect(save('gallery', 'a2', a.name)).rejects.toBeDefined();
    });

    test('handles a file rejected while the parts after it still arrive', async () => {
      const unhandled = jest.fn();
      process.on('unhandledRejection', unhandled);
      async function* slowParts(): AsyncGenerator<any> {
        yield { ...textFile('gallery', 'img'), mimetype: 'image/png' };
        await new Promise((resolve) => setTimeout(resolve, 20));
        yield textFile('gallery', 'a1');
      }

      try {
        await expect(
          service.saveFiles(slowParts(), resource, users)
        ).rejects.toMatchObject({ code: ErrorCode.FileUploadFailed });
        expect(unhandled).not.toHaveBeenCalled();
      } finally {
        process.off('unhandledRejection', unhandled);
      }
    });

    test('deletes the new files of a failed upload', async () => {
      await expect(
        service.saveFiles(
          partsOf(textFile('gallery', 'a1'), {
            ...textFile('gallery', 'img'),
            mimetype: 'image/png'
          }),
          resource,
          users
        )
      ).rejects.toMatchObject({ code: ErrorCode.FileUploadFailed });

      expect(rows).toHaveLength(0);
      expect(stored.size).toBe(0);
    });

    test('reports a replaced file a failed upload cannot restore', async () => {
      const a = await save('gallery', 'a1');
      const update = files.update.getMockImplementation()!;
      files.update.mockImplementation(async (args: Row) => {
        if (args.data.supersededAt === null) {
          throw new Error('Database down');
        }
        return update(args);
      });
      afterRestore = () => files.update.mockImplementation(update);

      await expect(
        service.saveFiles(
          partsOf(replacePart('gallery', a.name), textFile('gallery', 'a2'), {
            ...textFile('gallery', 'img'),
            mimetype: 'image/png'
          }),
          resource,
          users
        )
      ).rejects.toMatchObject({ code: ErrorCode.FileUploadFailed });
    });

    test('keeps the file count of an array field on a replace', async () => {
      const a = await save('gallery', 'a');
      await save('gallery', 'b');

      await expect(save('gallery', 'a2', a.name)).resolves.toMatchObject({
        version: 2
      });
      await expect(save('gallery', 'c')).rejects.toMatchObject({
        code: ErrorCode.FileLimitExceeded
      });
    });

    test('counts the concurrent uploads of a field against its maxCount', async () => {
      const results = await Promise.allSettled([
        save('gallery', 'a'),
        save('gallery', 'b'),
        save('gallery', 'c')
      ]);

      expect(results.map((result) => result.status)).toEqual([
        'fulfilled',
        'fulfilled',
        'rejected'
      ]);
      expect((results[2] as PromiseRejectedResult).reason).toMatchObject({
        code: ErrorCode.FileLimitExceeded
      });
      // The next uploads of the field are not held by the settled ones
      await expect(save('gallery', 'd')).rejects.toMatchObject({
        code: ErrorCode.FileLimitExceeded
      });
    });

    test('rejects a replace of a field without versions', async () => {
      const document = await save('document', 'first');

      await expect(
        save('document', 'second', document.name)
      ).rejects.toMatchObject({ code: ErrorCode.FileVersioningDisabled });
    });

    test('deletes the replaced file and its versions without file versions', async () => {
      await save('avatar', 'first');
      await save('avatar', 'second');
      configOverrides.STORAGE_VERSIONS_ENABLED = false;

      const third = await save('avatar', 'third');

      expect(rows.map((row) => row.name)).toEqual([third.name]);
      expect([...stored.keys()]).toEqual([third.name]);
    });
  });

  describe('pruning', () => {
    test('keeps at most the max count of versions', async () => {
      configOverrides.STORAGE_VERSIONS_MAX_COUNT = 2;

      await save('avatar', 'first');
      await save('avatar', 'second');
      const third = await save('avatar', 'third');

      expect(rows.map((row) => row.version)).toEqual([2, 3]);
      expect(stored.has(third.name)).toBe(true);
    });

    test('keeps every version with a max count of 0', async () => {
      configOverrides.STORAGE_VERSIONS_MAX_COUNT = 0;

      for (const content of ['1', '2', '3', '4']) {
        await save('avatar', content);
      }

      expect(rows).toHaveLength(4);
    });

    test('deletes the versions older than the max age of the field', async () => {
      setFiles({
        avatar: { mimeType: 'text/plain', versions: { maxAge: '1h' } }
      });
      const first = await save('avatar', 'first');
      await save('avatar', 'second');
      byId(first.id)!.supersededAt = new Date(Date.now() - 2 * 3_600_000);

      await save('avatar', 'third');

      expect(rows.map((row) => row.version)).toEqual([2, 3]);
    });

    test('deletes the expired versions of every field with a max age', async () => {
      setFiles({
        avatar: { mimeType: 'text/plain', versions: { maxAge: '1d' } }
      });
      const first = await save('avatar', 'first');
      await save('avatar', 'second');

      await expect(service.pruneExpiredVersions()).resolves.toBe(0);
      await expect(
        service.pruneExpiredVersions(new Date(Date.now() + 2 * 86_400_000))
      ).resolves.toBe(1);
      expect(byId(first.id)).toBeNull();
    });

    test('deletes the expired versions in batches', async () => {
      setFiles({
        avatar: { mimeType: 'text/plain', versions: { maxAge: '1d' } }
      });
      for (const content of ['1', '2', '3', '4']) {
        await save('avatar', content);
      }

      await expect(
        service.pruneExpiredVersions(new Date(Date.now() + 2 * 86_400_000), 1)
      ).resolves.toBe(3);
      expect(rows.map((row) => row.version)).toEqual([4]);
      expect(files.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({ take: 1, orderBy: { id: 'asc' } })
      );
    });

    test('logs a failed prune without failing the upload', async () => {
      await save('avatar', 'first');
      files.findMany.mockRejectedValueOnce(new Error('Database down'));

      await expect(save('avatar', 'second')).resolves.toMatchObject({
        version: 2
      });
    });

    test('tells whether a versioned field expires its versions', () => {
      expect(service.hasExpiringVersions()).toBe(false);

      setFiles({
        avatar: { mimeType: 'text/plain', versions: { maxAge: '1d' } }
      });
      expect(service.hasExpiringVersions()).toBe(true);

      configOverrides.STORAGE_VERSIONS_ENABLED = false;
      expect(service.hasExpiringVersions()).toBe(false);
    });

    test('fails the lookup of the expired versions on a database error', async () => {
      setFiles({
        avatar: { mimeType: 'text/plain', versions: { maxAge: '1d' } }
      });
      files.findMany.mockRejectedValueOnce(new Error('Database down'));

      await expect(service.pruneExpiredVersions()).rejects.toBeDefined();
    });
  });

  describe('reading', () => {
    test('serves a previous version only by the name of the current file', async () => {
      const first = await save('avatar', 'first');
      const second = await save('avatar', 'second');

      await service.stream(second.name, undefined, 1);
      expect(storage.stream).toHaveBeenLastCalledWith(first.name, 0, undefined);

      await service.download(second.name, undefined, 2);
      expect(storage.stream).toHaveBeenLastCalledWith(
        second.name,
        0,
        undefined
      );

      await expect(service.stream(first.name)).rejects.toMatchObject({
        code: ErrorCode.FileNotFound
      });
    });

    test('rejects a version that does not exist', async () => {
      const first = await save('avatar', 'first');

      await expect(
        service.stream(first.name, undefined, 2)
      ).rejects.toMatchObject({ code: ErrorCode.FileVersionNotFound });

      await save('avatar', 'second');
      const current = await service.findByName(rows[1].name);
      await expect(service.findVersion(current, 5)).rejects.toMatchObject({
        code: ErrorCode.FileVersionNotFound
      });
      await expect(service.findVersion(current, 'latest')).resolves.toBe(
        current
      );
    });

    test('hides the versions older than the max age', async () => {
      setFiles({
        avatar: { mimeType: 'text/plain', versions: { maxAge: '1h' } }
      });
      const first = await save('avatar', 'first');
      const second = await save('avatar', 'second');
      byId(first.id)!.supersededAt = new Date(Date.now() - 2 * 3_600_000);

      await expect(
        service.stream(second.name, undefined, 1)
      ).rejects.toMatchObject({ code: ErrorCode.FileVersionNotFound });
    });

    test('rejects a version of a field without versions', async () => {
      const document = await save('document', 'doc');

      await expect(
        service.stream(document.name, undefined, 1)
      ).rejects.toMatchObject({ code: ErrorCode.FileVersioningDisabled });
    });

    test('rejects a version with file versions disabled', async () => {
      const first = await save('avatar', 'first');
      configOverrides.STORAGE_VERSIONS_ENABLED = false;

      await expect(
        service.stream(first.name, undefined, 1)
      ).rejects.toMatchObject({ code: ErrorCode.FileVersioningDisabled });
    });

    test('lists the versions newest first, with the URL serving each one', async () => {
      await save('avatar', 'first');
      const second = await save('avatar', 'second');

      const versions = await service.listVersions(second.name, resource, users);

      expect(versions.map((file) => file.version)).toEqual([2, 1]);
      expect(versions[0].url).toMatch(/\/files\/public\/second-.+\.txt$/);
      expect(versions[1].url).toBe(`${versions[0].url}?version=1`);
    });

    test('lists the versions of a file of the resource only', async () => {
      const first = await save('avatar', 'first');

      await expect(
        service.listVersions(first.name, other, users)
      ).rejects.toMatchObject({ code: ErrorCode.FileForbidden });
    });

    test('lists the versions of a file still being processed', async () => {
      await save('avatar', 'first');
      const second = await save('avatar', 'second');
      byId(second.id)!.processingStatus = 'pending';

      const versions = await service.listVersions(second.name, resource, users);

      expect(versions.map((file) => file.version)).toEqual([2, 1]);
      await expect(service.stream(second.name)).rejects.toMatchObject({
        code: ErrorCode.FileNotReady
      });
    });

    test('fails the lookup of the versions on a database error', async () => {
      await save('avatar', 'first');
      const second = await save('avatar', 'second');
      files.findMany.mockRejectedValueOnce(new Error('Database down'));

      await expect(
        service.listVersions(second.name, resource, users)
      ).rejects.toBeDefined();
    });
  });

  describe('deleting', () => {
    test('deleting the latest version makes the previous one current', async () => {
      const first = await save('avatar', 'first');
      const second = await save('avatar', 'second');

      const deleted = await service.deleteVersions(
        { avatar: { name: second.name, version: 'latest' } },
        resource,
        users
      );

      expect(deleted.map((file) => file.name)).toEqual([second.name]);
      expect(owner.avatarId).toBe(first.id);
      expect(byId(first.id)?.supersededAt).toBeNull();
      expect(stored.has(second.name)).toBe(false);
    });

    test('links the previous version of an array field again', async () => {
      const a = await save('gallery', 'a1');
      const b = await save('gallery', 'a2', a.name);

      await service.deleteVersions(
        { gallery: [{ name: b.name, version: 2 }] },
        resource,
        users
      );

      expect(owner.gallery).toEqual([a.id]);
    });

    test('fails the delete of the latest version on a database error', async () => {
      await save('avatar', 'first');
      const second = await save('avatar', 'second');
      files.delete.mockRejectedValueOnce(new Error('Database down'));

      await expect(
        service.deleteVersions(
          { avatar: { name: second.name, version: 'latest' } },
          resource,
          users
        )
      ).rejects.toMatchObject({ code: ErrorCode.FileDeleteFailed });
    });

    test('deletes the only version as the file itself', async () => {
      const first = await save('avatar', 'first');

      await service.deleteVersions(
        { avatar: { name: first.name, version: 'latest' } },
        resource,
        users
      );

      expect(rows).toHaveLength(0);
      expect(owner.avatarId).toBeNull();
    });

    test('deletes a previous version alone', async () => {
      const first = await save('avatar', 'first');
      const second = await save('avatar', 'second');

      const [deleted] = await service.deleteVersions(
        { avatar: [{ name: second.name, version: 1 }] },
        resource,
        users
      );

      expect(deleted.url).toMatch(/\?version=1$/);
      expect(byId(first.id)).toBeNull();
      expect(owner.avatarId).toBe(second.id);
    });

    test('fails when no version could be deleted', async () => {
      const first = await save('avatar', 'first');

      await expect(
        service.deleteVersions({}, resource, users)
      ).rejects.toMatchObject({ code: ErrorCode.FileNoneProvided });
      await expect(
        service.deleteVersions(
          { avatar: { name: first.name, version: 3 } },
          resource,
          users
        )
      ).rejects.toMatchObject({ code: ErrorCode.FileDeleteFailed });
      await expect(
        service.deleteVersions(
          { gallery: { name: first.name, version: 1 } },
          resource,
          users
        )
      ).rejects.toMatchObject({ code: ErrorCode.FileDeleteFailed });
    });

    test('runs the delete check of the policy on the version', async () => {
      const canDelete = jest.fn().mockResolvedValue(false);
      context.resource.policies.set('User', {
        modelName: 'User',
        files: { avatar: { accessType: 'public', canDelete } }
      } as any);
      await save('avatar', 'first');
      const second = await save('avatar', 'second');

      const error = await service
        .deleteVersions(
          { avatar: { name: second.name, version: 1 } },
          resource,
          users
        )
        .catch((e) => e);

      expect(error.details.errors[0]).toContain('forbidden');
      expect(canDelete).toHaveBeenCalledWith(
        null,
        resource,
        expect.objectContaining({ version: 1 })
      );
    });

    test('fails the delete of a version the storage keeps', async () => {
      await save('avatar', 'first');
      const second = await save('avatar', 'second');
      storage.delete.mockResolvedValueOnce(false);

      await expect(
        service.deleteVersions(
          { avatar: { name: second.name, version: 1 } },
          resource,
          users
        )
      ).rejects.toMatchObject({ code: ErrorCode.FileDeleteFailed });
    });

    test('fails the delete of a version on a database error', async () => {
      await save('avatar', 'first');
      const second = await save('avatar', 'second');
      files.delete.mockRejectedValueOnce(new Error('Database down'));

      await expect(
        service.deleteVersions(
          { avatar: { name: second.name, version: 1 } },
          resource,
          users
        )
      ).rejects.toMatchObject({ code: ErrorCode.FileDeleteFailed });
    });

    test('deleting a file deletes all its versions', async () => {
      await save('avatar', 'first');
      const second = await save('avatar', 'second');

      await service.deleteFiles({ avatar: second.name }, resource, users);

      expect(rows).toHaveLength(0);
      expect(stored.size).toBe(0);
    });

    test('logs the versions of a deleted file it cannot delete', async () => {
      await save('avatar', 'first');
      const second = await save('avatar', 'second');
      files.findMany.mockRejectedValueOnce(new Error('Database down'));

      await service.deleteFiles({ avatar: second.name }, resource, users);

      expect(rows).toHaveLength(1);
    });
  });

  describe('kept uploads', () => {
    let processor: { supports: jest.Mock; process: jest.Mock };

    const image = (options: Row = {}) => ({
      mimeType: 'image/png',
      image: { keepOriginal: true, ...options }
    });
    const savePhoto = (content: string = 'uploaded', field: string = 'photo') =>
      service.saveBuffer(
        field,
        { name: 'cat.png', mimeType: 'image/png', data: Buffer.from(content) },
        resource,
        users
      );
    const originalOf = (file: Row) =>
      rows.find((row) => row.originalOf === file.name);

    beforeEach(() => {
      setFiles({
        photo: image(),
        gallery: { ...image(), array: true, maxCount: 2 }
      });
      context.resource.policies.set('User', {
        modelName: 'User',
        files: {
          photo: { accessType: 'public' },
          gallery: { accessType: 'public' }
        }
      } as any);

      processor = {
        supports: jest.fn((mimeType: string) => mimeType === 'image/png'),
        process: jest.fn((stream: Readable) =>
          Readable.from(
            (async function* () {
              let text = '';
              for await (const chunk of stream) {
                text += chunk;
              }
              yield Buffer.from(`processed ${text}`);
            })()
          )
        )
      };
      define(processor, ImageProcessor);
      service = new FileService();
    });

    test('keeps the upload as a file of its own beside the processed one', async () => {
      const file = await savePhoto();
      const original = originalOf(file)!;

      expect(stored.get(file.name)).toBe('processed uploaded');
      expect(stored.get(original.name)).toBe('uploaded');
      expect(original.name).toBe(file.name.replace(/\.png$/, '.original.png'));
      expect(original).toMatchObject({
        originalName: 'cat.png',
        mimeType: 'image/png',
        sizeBytes: 8,
        resourceName: 'User',
        resourceField: 'photo',
        resourceId: '1',
        originalOf: file.name
      });
      expect(original.checksum).toMatch(/^[0-9a-f]{64}$/);
      // What the file records about its upload, told only by a field exposing it
      expect(file).toMatchObject({
        originalFileName: original.name,
        originalFileMimeType: 'image/png',
        originalFileSizeBytes: 8,
        originalFileChecksum: original.checksum,
        sizeBytes: 18,
        originalUrl: null,
        originalMimeType: null,
        originalSizeBytes: null,
        originalChecksum: null
      });
      expect(owner.photoId).toBe(file.id);
    });

    test('names a kept upload apart from a file taking its name', async () => {
      storage.exists.mockImplementation(async (name: string) =>
        /cat-[^.]+\.original\.png$/.test(name)
      );

      const file = await savePhoto();

      expect(file.originalFileName).toMatch(/\.[0-9a-f]+\.original\.png$/);
    });

    test('returns and serves the kept upload of a field exposing it', async () => {
      setFiles({ photo: image({ exposeOriginal: true }) });

      const file = await savePhoto();

      expect(file.originalUrl).toMatch(
        /\/files\/public\/cat-.+\.original\.png$/
      );
      expect(file).toMatchObject({
        sizeBytes: 18,
        originalMimeType: 'image/png',
        originalSizeBytes: 8,
        originalChecksum: originalOf(file)!.checksum
      });
      await expect(
        service.stream(file.originalFileName!)
      ).resolves.toMatchObject({ mimeType: 'image/png' });
    });

    test('serves the kept upload of a field not exposing it to the application only', async () => {
      const file = await savePhoto();

      await expect(
        service.stream(file.originalFileName!)
      ).rejects.toMatchObject({ code: ErrorCode.FileNotFound });
      await expect(
        runAsSystem(() => service.stream(file.originalFileName!))
      ).resolves.toMatchObject({ mimeType: 'image/png' });
      await expect(service.stream(file.name)).resolves.toBeDefined();
    });

    test('does not count the kept uploads as files of the field', async () => {
      await savePhoto('one', 'gallery');
      await savePhoto('two', 'gallery');

      expect(rows).toHaveLength(4);
      await expect(savePhoto('three', 'gallery')).rejects.toMatchObject({
        code: ErrorCode.FileLimitExceeded
      });
    });

    test('keeps the upload of every version of a file', async () => {
      const first = await savePhoto('first');
      const second = await savePhoto('second');

      expect(second.version).toBe(2);
      expect(stored.get(first.originalFileName!)).toBe('first');
      expect(stored.get(second.originalFileName!)).toBe('second');

      const versions = await service.listVersions(second.name, resource, users);
      expect(versions.map((file) => file.version)).toEqual([2, 1]);

      await service.deleteVersions(
        { photo: { name: second.name, version: 1 } },
        resource,
        users
      );
      expect(stored.has(first.originalFileName!)).toBe(false);
      expect(stored.has(second.originalFileName!)).toBe(true);

      await service.deleteVersions(
        { photo: { name: second.name, version: 'latest' } },
        resource,
        users
      );
      expect(rows).toEqual([]);
      expect(stored.size).toBe(0);
    });

    test('deletes the kept upload with a replaced file of a field without versions', async () => {
      setFiles({ photo: { ...image(), versions: false } });
      const first = await savePhoto('first');

      const second = await savePhoto('second');

      expect(stored.has(first.name)).toBe(false);
      expect(stored.has(first.originalFileName!)).toBe(false);
      expect(rows.map((row) => row.name).sort()).toEqual(
        [second.name, second.originalFileName].sort()
      );
    });

    test('deletes the kept upload with its file', async () => {
      const file = await savePhoto();

      await service.deleteFile(file.name, 'photo', resource, users);

      expect(rows).toEqual([]);
      expect(stored.size).toBe(0);
    });

    test('reports a kept upload that cannot be deleted with its file', async () => {
      const file = await savePhoto();
      const remove = storage.delete.getMockImplementation();
      storage.delete.mockImplementation(async (name: string) =>
        name === file.originalFileName ? false : remove(name)
      );

      await expect(
        service.deleteFile(file.name, 'photo', resource, users)
      ).resolves.toMatchObject({ name: file.name });
      expect(stored.has(file.originalFileName!)).toBe(true);
    });

    test('deletes the kept uploads with the files of a deleted resource', async () => {
      const file = await savePhoto();

      const deleted = await service.deleteResourcesFiles('User', [1]);

      expect(deleted.map((row) => row.name)).toEqual([file.name]);
      expect(rows).toEqual([]);
      expect(stored.size).toBe(0);
    });

    test('never deletes or replaces a kept upload on its own', async () => {
      const file = await savePhoto('one', 'gallery');
      const name = file.originalFileName!;

      await expect(
        service.deleteFile(name, 'gallery', resource, users)
      ).rejects.toMatchObject({ code: ErrorCode.FileNotFound });
      await expect(
        service.deleteVersions(
          { gallery: { name, version: 'latest' } },
          resource,
          users
        )
      ).rejects.toMatchObject({ code: ErrorCode.FileDeleteFailed });
      await expect(
        service.saveBuffer(
          'gallery',
          { name: 'cat.png', mimeType: 'image/png', data: Buffer.from('two') },
          resource,
          users,
          name
        )
      ).rejects.toMatchObject({ code: ErrorCode.FileReplaceTargetInvalid });
      expect(stored.get(name)).toBe('one');
    });

    test('keeps nothing of an upload its processor fails on', async () => {
      processor.process.mockImplementation(
        () =>
          new Readable({
            read() {
              this.destroy(new Error('Not an image'));
            }
          })
      );

      await expect(savePhoto()).rejects.toThrow('Not an image');

      expect(rows).toEqual([]);
      expect(stored.size).toBe(0);
    });

    test('keeps nothing of an upload that cannot be read back from storage', async () => {
      storage.stream.mockResolvedValue(null);

      await expect(savePhoto()).rejects.toMatchObject({
        code: ErrorCode.FileStorageError
      });

      expect(rows).toEqual([]);
      expect(stored.size).toBe(0);
    });

    test.each([
      [
        'the kept upload',
        () => files.create.mockRejectedValueOnce(new Error('Database down'))
      ],
      [
        'the file',
        () => users.update.mockRejectedValueOnce(new Error('Database down'))
      ]
    ])('keeps nothing when %s cannot be saved', async (_name, fail) => {
      fail();

      await expect(savePhoto()).rejects.toBeDefined();

      expect(rows).toEqual([]);
      expect(stored.size).toBe(0);
    });

    test('keeps nothing of an upload over the size limit', async () => {
      setFiles({ photo: { ...image(), maxSize: '4 B' } });

      await expect(savePhoto()).rejects.toMatchObject({
        code: ErrorCode.FileTooLarge
      });

      expect(stored.size).toBe(0);
    });

    test('leaves the upload of a file processed in the background to its job', async () => {
      setFiles({ photo: image({ processing: 'background' }) });
      const enqueue = jest.fn().mockResolvedValue(true);
      define({ canDefer: () => true, enqueue }, FileProcessingService);
      service = new FileService();

      const file = await savePhoto();

      expect(rows).toHaveLength(1);
      expect(stored.get(file.name)).toBe('uploaded');
      expect(file).toMatchObject({ processingStatus: 'pending' });
      expect(file.originalFileName).toBeUndefined();
      expect(enqueue).toHaveBeenCalled();
    });
  });
});

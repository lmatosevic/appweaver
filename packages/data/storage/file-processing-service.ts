import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  AppweaverError,
  AudioProcessor,
  ConfigurationError,
  createLogger,
  Database,
  ErrorCode,
  Events,
  FileError,
  ImageProcessor,
  LIFECYCLE,
  makeHash,
  OnReady,
  Queue,
  QueueProcessor,
  ResourceId,
  Storage,
  VideoProcessor
} from '@appweaver/common';
import {
  CacheService,
  inject,
  injectModel,
  queueConfig
} from '@appweaver/core';
import { context } from '@appweaver/core/internal';
import { PrismaDatabase } from '../database/prisma-database';
import { toDatabaseError } from '../database/database-error';
import { File } from '../types/generated';
import {
  buildFileUrl,
  buildOriginalFileInfo,
  freeOriginalFileName
} from '../utils/file-util';
import { audioConfig } from './audio-config';
import { fileProcessingConfig } from './file-processing-config';
import { imageConfig } from './image-config';
import { selectFileProcessor } from './utils/file-processor-util';
import { videoConfig } from './video-config';

const logger = createLogger('storage');

/** The queue of the files processed in the background. */
export const FILE_PROCESSING_QUEUE = 'fileProcessing';

/** The first wait between the attempts of a file, doubled by each one. */
const RETRY_DELAY = 5000;

/** The longest error kept on a file. */
const ERROR_LENGTH = 1023;

type FileProcessingJob = { fileId: ResourceId };

type ProcessedContent = {
  sizeBytes: number;
  checksum: string;
  mimeType: string;
};

/**
 * Processes the files of the fields with `processing: 'background'`: the upload stores a file as it is uploaded with
 * the `pending` status, and a job of the `fileProcessing` queue replaces its content with the processed one, the file
 * becoming `ready`, or `failed` once its attempts are used up.
 */
export class FileProcessingService implements OnReady {
  static [LIFECYCLE] = true;

  /** @internal */
  private readonly _db = inject<PrismaDatabase>(Database as any);
  /** @internal */
  private readonly _storage = inject(Storage);
  /** @internal */
  private readonly _cacheService = inject(CacheService, false);
  /** @internal */
  private readonly _imageProcessor = inject(ImageProcessor, false);
  /** @internal */
  private readonly _audioProcessor = inject(AudioProcessor, false);
  /** @internal */
  private readonly _videoProcessor = inject(VideoProcessor, false);
  /** @internal */
  private _queue?: QueueProcessor<FileProcessingJob, void>;
  /** @internal */
  private _worker = false;
  /** @internal */
  private _warned = false;

  /**
   * Starts processing the files of the queue, when a file field is processed in the background.
   *
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` if a processor this instance transcodes with cannot run.
   */
  public onReady(): void {
    this.assertProcessorsAvailable();

    if (
      this._worker ||
      !fileProcessingConfig.WORKER ||
      !this.hasBackgroundFields()
    ) {
      return;
    }

    const queue = this.queue();
    if (!queue) {
      this.warnNoQueue();
      return;
    }

    queue.addWorker((job) => this.process(job.data.fileId), {
      concurrency: fileProcessingConfig.CONCURRENCY
    });
    this._worker = true;
  }

  /**
   * Whether a file field, or the config of a media type, processes its files in the background. The videos are by
   * default, so they count only once a file field has a `video` config.
   *
   * @return {boolean} Whether files are processed in the background.
   */
  public hasBackgroundFields(): boolean {
    return (
      imageConfig.PROCESSING === 'background' ||
      audioConfig.PROCESSING === 'background' ||
      [...context.resource.models.values()].some((model) =>
        Object.values(model.config.files ?? {}).some(
          (field) =>
            field.image?.processing === 'background' ||
            field.audio?.processing === 'background' ||
            (field.video &&
              (field.video.processing ?? videoConfig.PROCESSING) ===
                'background')
        )
      )
    );
  }

  /**
   * Whether the files can be processed in the background, which needs a queue. Without one they are processed in
   * their upload.
   *
   * @return {boolean} Whether a queue is enabled.
   */
  public canDefer(): boolean {
    if (this.queue()) {
      return true;
    }
    this.warnNoQueue();
    return false;
  }

  /**
   * Sends a `pending` file to the queue. A file that could not be sent is sent again by the `fileProcessing`
   * maintenance job.
   *
   * @param {Pick<File, 'id' | 'name'>} file - The file to process.
   * @return {Promise<boolean>} Whether the file was sent.
   */
  public async enqueue(file: Pick<File, 'id' | 'name'>): Promise<boolean> {
    try {
      await this.queue()!.sendJob({ fileId: file.id }, 'process', {
        attempts: fileProcessingConfig.ATTEMPTS,
        backoff: { type: 'exponential', delay: RETRY_DELAY }
      });
      return true;
    } catch (e) {
      logger.error(
        { fileName: file.name, error: e },
        'Cannot send the file to the processing queue'
      );
      return false;
    }
  }

  /**
   * Processes a `pending` file: replaces its content with the processed one and marks it `ready`. A file that is not of
   * its type, or out of attempts, is marked `failed`. Any other failure leaves it `pending` and is thrown, for the queue
   * to try again. A file that is not `pending` is left as it is, i.e. one another instance is processing.
   *
   * @param {ResourceId} fileId - The ID of the file.
   * @return {Promise<void>} Resolves once the file is `ready`, `failed` or skipped.
   */
  public async process(fileId: ResourceId): Promise<void> {
    const file = await this.claim(fileId);
    if (!file) {
      return;
    }

    if (file.processingAttempts > fileProcessingConfig.ATTEMPTS) {
      // Its last attempt ended without an outcome, i.e. the instance stopped
      await this.finish(file, {
        processingStatus: 'failed',
        processingError: 'The processing of the file did not complete'
      });
      return;
    }

    const heartbeat = this.startHeartbeat(file);
    try {
      const content = await this.run(file);
      // Not written back when the file was deleted meanwhile
      if (content) {
        await this.finish(
          file,
          { ...content, processingStatus: 'ready', processingError: null },
          content.checksum !== undefined
        );
      }
    } catch (e) {
      const message = errorText(e);
      if (
        isPermanent(e) ||
        file.processingAttempts >= fileProcessingConfig.ATTEMPTS
      ) {
        logger.error(
          { fileName: file.name, error: e },
          'File processing failed'
        );
        await this.finish(file, {
          processingStatus: 'failed',
          processingError: message
        });
        return;
      }

      await this.update(file.id, 'processing', {
        processingStatus: 'pending',
        processingError: message
      });
      throw e;
    } finally {
      clearInterval(heartbeat);
    }
  }

  /**
   * Sends the files left `pending` or `processing` for longer than `storage.processing.staleAfter` to the queue again,
   * i.e. the ones whose job a restart lost. Run by the `fileProcessing` maintenance job.
   *
   * @param {Date} [now] - The time the age counts back from.
   * @param {number} [batchSize=1000] - The most files read at once.
   * @return {Promise<number>} The number of files sent.
   */
  public async recover(
    now: Date = new Date(),
    batchSize: number = 1000
  ): Promise<number> {
    const stale = {
      processingStatus: { in: ['pending', 'processing'] },
      updatedAt: {
        lt: new Date(now.getTime() - fileProcessingConfig.STALE_AFTER)
      }
    };

    let count = 0;
    // Paged by ID, so a file that could not be sent is not read again
    let afterId: ResourceId | undefined;
    let files: Pick<File, 'id' | 'name'>[];
    do {
      files = await this.query((client) =>
        client.findMany({
          where:
            afterId === undefined ? stale : { ...stale, id: { gt: afterId } },
          select: { id: true, name: true },
          orderBy: { id: 'asc' },
          take: batchSize
        })
      );

      for (const file of files) {
        afterId = file.id;
        // Only while still stale, so two instances do not send the same file
        const claimed = await this.query((client) =>
          client.updateMany({
            where: { ...stale, id: file.id },
            data: { processingStatus: 'pending', updatedAt: new Date() }
          })
        );
        if (claimed.count > 0 && (await this.enqueue(file))) {
          count++;
        }
      }
    } while (files.length >= batchSize);

    if (count > 0) {
      logger.info({ count }, 'Stale files sent to the processing queue');
    }

    return count;
  }

  /**
   * Sends a `failed` file to the queue again, with all its attempts.
   *
   * @param {ResourceId} fileId - The ID of the file.
   * @return {Promise<boolean>} Whether the file was `failed` and is sent.
   */
  public async retry(fileId: ResourceId): Promise<boolean> {
    const file = await this.query((client) =>
      client.findFirst({ where: { id: fileId, processingStatus: 'failed' } })
    );
    return !!file && this.resend(file);
  }

  /**
   * Processes a file again from its kept upload (`keepOriginal`), i.e. after the `image`, `audio` or `video` options
   * of its field changed. The file is `pending` and not served until the job replaced its content.
   *
   * @param {ResourceId} fileId - The ID of the file.
   * @return {Promise<boolean>} Whether the file keeps its upload, is not being processed, and is sent.
   */
  public async reprocess(fileId: ResourceId): Promise<boolean> {
    const file = await this.query((client) =>
      client.findFirst({
        where: {
          id: fileId,
          originalFileName: { not: null },
          OR: [
            { processingStatus: null },
            { processingStatus: { in: ['ready', 'failed'] } }
          ]
        }
      })
    );
    return !!file && this.resend(file);
  }

  /**
   * Checks the audio and the video processors this instance transcodes with, i.e. the binaries of FFmpeg: in the
   * upload of a field processed inline, and in the jobs of the background ones unless another instance runs them
   * (`storage.processing.worker`, `queue.workers`). An instance only sending its files to the queue needs no binary.
   *
   * @internal
   */
  private assertProcessorsAvailable(): void {
    // Without a queue the background fields are processed in their upload
    const runsJobs =
      (fileProcessingConfig.WORKER && queueConfig.WORKERS) || !this.queue();
    const fields = [...context.resource.models.values()].flatMap((model) =>
      Object.values(model.config.files ?? {})
    );
    const transcodes = (media: 'audio' | 'video', processing: string) =>
      fields.some(
        (field) =>
          field[media] &&
          (runsJobs || (field[media].processing ?? processing) === 'inline')
      );

    if (transcodes('audio', audioConfig.PROCESSING)) {
      this._audioProcessor?.assertAvailable?.();
    }
    if (transcodes('video', videoConfig.PROCESSING)) {
      this._videoProcessor?.assertAvailable?.();
    }
  }

  /**
   * Makes a file `pending` with all its attempts and sends it to the queue, unless its status changed meanwhile.
   *
   * @internal
   */
  private async resend(file: File): Promise<boolean> {
    if (!this.queue()) {
      return false;
    }

    const updated = await this.update(file.id, file.processingStatus ?? null, {
      processingStatus: 'pending',
      processingError: null,
      processingAttempts: 0
    });
    return updated && this.enqueue(file);
  }

  /**
   * Takes a `pending` file for processing, counting the attempt.
   *
   * @internal
   */
  private async claim(fileId: ResourceId): Promise<File | null> {
    const claimed = await this.update(fileId, 'pending', {
      processingStatus: 'processing',
      processingAttempts: { increment: 1 }
    });
    if (!claimed) {
      return null;
    }
    return this.query((client) => client.findFirst({ where: { id: fileId } }));
  }

  /**
   * Replaces the content of a file in storage with the processed one.
   *
   * @internal
   */
  private async run(
    file: File
  ): Promise<Partial<ProcessedContent> | undefined> {
    const fileConfig = injectModel(file.resourceName ?? '', false)?.config
      .files?.[file.resourceField ?? ''];

    // A file keeping its upload is processed from it, also when processed again
    let content: Pick<File, 'name' | 'mimeType'> = file;
    if (file.originalFileName) {
      const original = await this.query((client) =>
        client.findFirst({ where: { name: file.originalFileName } })
      );
      if (!original) {
        throw new FileError(
          ErrorCode.FileNotFound,
          'The original of the file does not exist',
          { fileName: file.originalFileName }
        );
      }
      content = original;
    }

    const processor =
      fileConfig &&
      selectFileProcessor(content.mimeType, fileConfig, {
        image: this._imageProcessor,
        audio: this._audioProcessor,
        video: this._videoProcessor
      });
    if (!processor) {
      logger.warn(
        { fileName: file.name, mimeType: file.mimeType },
        'No processor for the file, kept as uploaded'
      );
      return {};
    }

    if (processor.keepOriginal && !file.originalFileName) {
      const original = await this.keepOriginal(file);
      if (!original) {
        return undefined;
      }
      content = original;
    }

    const source = await this._storage.stream(content.name, 0);
    if (!source) {
      throw new FileError(
        ErrorCode.FileStorageError,
        'Error reading file from storage'
      );
    }

    const tempDir = await fsp.mkdtemp(
      path.join(fileProcessingConfig.TEMP_DIR ?? os.tmpdir(), 'appweaver-file-')
    );
    try {
      const tempPath = path.join(tempDir, 'content');
      const start = performance.now();
      await pipeline(
        processor.process(source.stream),
        fs.createWriteStream(tempPath)
      );

      const [checksum, { size }] = await Promise.all([
        makeHash(fs.createReadStream(tempPath)),
        fsp.stat(tempPath)
      ]);

      if (!(await this.isProcessing(file.id))) {
        return undefined;
      }

      // Under its own name, so its URL and the row of its resource stay the same
      const mimeType = processor.output?.mimeType ?? file.mimeType;
      const stored = await this._storage.store(
        file.name,
        fs.createReadStream(tempPath),
        { contentType: mimeType, size }
      );
      if (!stored) {
        throw new FileError(
          ErrorCode.FileStorageError,
          'Error saving file to storage'
        );
      }

      logger.debug(
        {
          fileName: file.name,
          media: processor.media,
          sizeBytes: size,
          durationMs: Math.round(performance.now() - start)
        },
        'File processed'
      );

      return { sizeBytes: size, checksum, mimeType };
    } finally {
      // A failed processor leaves the content it did not read open
      source.stream.destroy();
      await fsp.rm(tempDir, { recursive: true, force: true });
    }
  }

  /**
   * Keeps the upload of a file as a file of its own, before its content is replaced with the processed one.
   *
   * @internal
   */
  private async keepOriginal(
    file: File
  ): Promise<Pick<File, 'name' | 'mimeType'> | undefined> {
    const source = await this._storage.stream(file.name, 0);
    if (!source) {
      throw new FileError(
        ErrorCode.FileStorageError,
        'Error reading file from storage'
      );
    }

    const name = await this._storage.store(
      await freeOriginalFileName(file.name, file.originalName, (taken) =>
        this._storage.exists(taken)
      ),
      source.stream,
      { contentType: file.mimeType, size: file.sizeBytes }
    );
    if (!name) {
      throw new FileError(
        ErrorCode.FileStorageError,
        'Error saving file to storage'
      );
    }

    // The file is still the upload: its type, size and checksum are those of the kept one
    const kept = {
      originalFileName: name,
      originalFileMimeType: file.mimeType,
      originalFileSizeBytes: file.sizeBytes,
      originalFileChecksum: file.checksum
    };

    let linked = false;
    try {
      await this.query((client) =>
        client.create({
          data: {
            name,
            originalName: file.originalName,
            mimeType: file.mimeType,
            sizeBytes: file.sizeBytes,
            checksum: file.checksum,
            resourceField: file.resourceField,
            resourceName: file.resourceName,
            resourceId: file.resourceId,
            originalOf: file.name,
            ...(file.createdById != null
              ? { createdById: file.createdById }
              : {})
          }
        })
      );
      linked = await this.update(file.id, 'processing', kept);
    } finally {
      // The file was deleted meanwhile, or the upload could not be recorded
      if (!linked) {
        await this.query((client) =>
          client.deleteMany({ where: { name } })
        ).catch(() => undefined);
        await this._storage.delete(name);
      }
    }
    if (!linked) {
      return undefined;
    }

    Object.assign(file, kept);
    return { name, mimeType: file.mimeType };
  }

  /**
   * Sets the outcome of a file being processed, telling the listeners and the cache of its resource. The content of a
   * file deleted while it was stored is removed from storage, where the processing has written it again.
   *
   * @internal
   */
  private async finish(
    file: File,
    data: Partial<File>,
    stored: boolean = false
  ): Promise<void> {
    if (!(await this.update(file.id, 'processing', data))) {
      const exists =
        !stored ||
        (await this.query((client) =>
          client.findFirst({ where: { name: file.name }, select: { id: true } })
        ));
      if (!exists) {
        await this._storage.delete(file.name);
      }
      return;
    }

    const previous: Partial<File> = {
      ...file,
      url: buildFileUrl(file),
      ...buildOriginalFileInfo(file)
    };
    // Hidden from the output of the model
    delete previous.processingAttempts;
    inject(Events, false)?.emitResourceEvent('File', 'update', {
      current: { ...previous, ...data },
      previous
    });
    if (file.resourceName) {
      await this._cacheService?.invalidateCache(
        file.resourceName,
        'uploadFiles'
      );
    }
  }

  /**
   * Keeps a file being processed from looking stale, for a processing longer than `storage.processing.staleAfter`.
   *
   * @internal
   */
  private startHeartbeat(file: File): NodeJS.Timeout {
    const heartbeat = setInterval(
      () => {
        this.update(file.id, 'processing', { updatedAt: new Date() }).catch(
          (e) =>
            logger.warn(
              { fileName: file.name, error: e },
              'Cannot update the file being processed'
            )
        );
      },
      Math.ceil(fileProcessingConfig.STALE_AFTER / 3)
    );
    heartbeat.unref();
    return heartbeat;
  }

  /** @internal */
  private async isProcessing(fileId: ResourceId): Promise<boolean> {
    const file = await this.query((client) =>
      client.findFirst({
        where: { id: fileId, processingStatus: 'processing' },
        select: { id: true }
      })
    );
    return !!file;
  }

  /**
   * Updates a file only while it has a status, so two instances never take the same file.
   *
   * @internal
   */
  private async update(
    fileId: ResourceId,
    status: NonNullable<File['processingStatus']> | null,
    data: Record<string, unknown>
  ): Promise<boolean> {
    const result = await this.query((client) =>
      client.updateMany({
        where: { id: fileId, processingStatus: status },
        data
      })
    );
    return result.count > 0;
  }

  /** @internal */
  private async query<T = any>(
    operation: (client: Record<string, any>) => Promise<any>
  ): Promise<T> {
    try {
      return await operation(this._db.client().file);
    } catch (e) {
      throw toDatabaseError(e, 'File');
    }
  }

  /** @internal */
  private queue(): QueueProcessor<FileProcessingJob, void> | undefined {
    this._queue ??= inject(Queue, false)?.get<FileProcessingJob, void>(
      FILE_PROCESSING_QUEUE
    );
    return this._queue;
  }

  /** @internal */
  private warnNoQueue(): void {
    if (!this._warned) {
      this._warned = true;
      logger.warn(
        'Files are set to be processed in the background, but no queue provider is enabled: they are processed in their upload'
      );
    }
  }
}

/** A failure another attempt cannot fix: a file that is not of its type, or a processor that cannot run. */
function isPermanent(error: unknown): boolean {
  return (
    error instanceof ConfigurationError ||
    (error instanceof AppweaverError &&
      error.code === ErrorCode.FileProcessingFailed)
  );
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, ERROR_LENGTH);
}

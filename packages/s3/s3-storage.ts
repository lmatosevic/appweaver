import { Readable } from 'node:stream';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  S3Client
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  ConfigurationError,
  ContentStream,
  createLogger,
  ErrorCode,
  errorMessage,
  FileUrlOptions,
  findReservedStoragePath,
  HealthCheckResult,
  normalizeStoragePath,
  OnDestroy,
  Storage,
  StoreOptions
} from '@appweaver/common';
import { storageConfig } from '@appweaver/core';
import { s3Config } from './config';

const logger = createLogger('storage');

/** The longest a signed URL of the Signature Version 4 is valid, in seconds (7 days). */
const MAX_URL_SECONDS = 604800;

/**
 * Stores the files as the objects of a bucket of AWS S3, or of a service with its API (Cloudflare R2, SeaweedFS, Google
 * Cloud Storage, ...), under the names the `local` storage keeps them by, so every instance of the application reads
 * the same files.
 */
export class S3Storage extends Storage implements OnDestroy {
  /** @internal */
  private readonly _client: S3Client;

  /** @internal */
  private readonly _bucket: string;

  /** @internal */
  private readonly _prefix: string;

  /**
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` if the bucket is missing, only one of the access key ID and
   * the secret access key is set, or the prefix is not a path inside the bucket.
   */
  constructor() {
    super();

    const { BUCKET, ACCESS_KEY_ID, SECRET_ACCESS_KEY, PREFIX } = s3Config;
    if (!BUCKET) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        'The S3 storage needs the `storage.s3.bucket` config (STORAGE_S3_BUCKET), or select another storage with STORAGE_PROVIDER=local'
      );
    }
    if (!ACCESS_KEY_ID !== !SECRET_ACCESS_KEY) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        'The S3 storage needs both the `storage.s3.accessKeyId` and `storage.s3.secretAccessKey` config (STORAGE_S3_ACCESS_KEY_ID, STORAGE_S3_SECRET_ACCESS_KEY), or neither for the credentials of the AWS environment'
      );
    }

    // Relative to the bucket, so the slashes around it are dropped
    const prefix = (PREFIX ?? '').replace(/^[\\/]+|[\\/]+$/g, '');
    const prefixPath = prefix ? normalizeStoragePath(prefix) : '';
    if (prefixPath === null) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `The \`storage.s3.prefix\` config (STORAGE_S3_PREFIX) is not a path inside the bucket: '${PREFIX}'`
      );
    }

    this._bucket = BUCKET;
    this._prefix = prefixPath ? `${prefixPath}/` : '';

    this._client = new S3Client({
      region: s3Config.REGION,
      forcePathStyle: s3Config.FORCE_PATH_STYLE,
      // The services with the S3 API reject the checksums the SDK adds to every request by default
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      requestHandler: { connectionTimeout: s3Config.TIMEOUT },
      ...(s3Config.ENDPOINT ? { endpoint: s3Config.ENDPOINT } : {}),
      ...(ACCESS_KEY_ID && SECRET_ACCESS_KEY
        ? {
            credentials: {
              accessKeyId: ACCESS_KEY_ID,
              secretAccessKey: SECRET_ACCESS_KEY
            }
          }
        : {})
    });
  }

  /** Checks the bucket, only logging when it cannot be reached: the health check reports it from then on. */
  public async onInit(): Promise<void> {
    const { success, message } = await this.checkHealth();
    if (success) {
      logger.info(
        `S3 storage initialized: s3://${this._bucket}/${this._prefix}`
      );
    } else {
      logger.error(
        `S3 storage bucket '${this._bucket}' is not reachable: ${message}`
      );
    }
  }

  public async onDestroy(): Promise<void> {
    this._client.destroy();
  }

  public async stream(
    fileName: string,
    start: number = 0,
    end?: number
  ): Promise<ContentStream | null> {
    const key = this.resolveKey(fileName, 'stream');
    if (!key) {
      return null;
    }

    try {
      const response = await this.answered((abortSignal) =>
        this._client.send(
          new GetObjectCommand({
            Bucket: this._bucket,
            Key: key,
            Range: byteRange(start, end)
          }),
          { abortSignal }
        )
      );

      return {
        stream: response.Body as Readable,
        size: totalSize(response.ContentRange) ?? response.ContentLength ?? 0
      };
    } catch (e) {
      if (!isNotFound(e)) {
        logger.error(e, `Error streaming file: ${key}`);
      }
      return null;
    }
  }

  /** Uploads the stream in parts, so a file of any size is stored without being held in memory. */
  public async store(
    fileName: string,
    data: Readable,
    options?: StoreOptions
  ): Promise<string | null> {
    const key = this.resolveKey(fileName, 'store');
    if (!key) {
      // The stream must still be consumed to prevent request from hanging.
      data.resume();
      return null;
    }

    try {
      await new Upload({
        client: this._client,
        params: {
          Bucket: this._bucket,
          Key: key,
          Body: data,
          ContentType: options?.contentType
        }
      }).done();
      return key.slice(this._prefix.length);
    } catch (e) {
      logger.error(e, `Error storing file: ${key}`);
      if (!data.destroyed) {
        data.resume();
      }
      return null;
    }
  }

  /** Deletes a file, also `true` for one that is not stored, which the bucket does not tell apart. */
  public async delete(fileName: string): Promise<boolean> {
    const key = this.resolveKey(fileName, 'delete');
    if (!key) {
      return false;
    }

    try {
      await this.answered((abortSignal) =>
        this._client.send(
          new DeleteObjectCommand({ Bucket: this._bucket, Key: key }),
          { abortSignal }
        )
      );
      return true;
    } catch (e) {
      logger.error(e, `Error deleting file: ${key}`);
      return false;
    }
  }

  public async exists(fileName: string): Promise<boolean> {
    const key = this.resolveKey(fileName, 'exists');
    if (!key) {
      return false;
    }

    try {
      await this.answered((abortSignal) =>
        this._client.send(
          new HeadObjectCommand({ Bucket: this._bucket, Key: key }),
          { abortSignal }
        )
      );
      return true;
    } catch (e) {
      if (!isNotFound(e)) {
        logger.error(e, `Error checking file: ${key}`);
      }
      return false;
    }
  }

  /**
   * Signs a URL the file is downloaded from the bucket with, without a request to it, unless `storage.s3.signedUrls`
   * is off. It is valid for `storage.urlTtl` by default, and for 7 days at most.
   */
  public async url(
    fileName: string,
    options?: FileUrlOptions
  ): Promise<string | null> {
    if (!s3Config.SIGNED_URLS) {
      return null;
    }

    const key = this.resolveKey(fileName, 'url');
    if (!key) {
      return null;
    }

    const seconds = Math.ceil(
      (options?.expiresIn ?? storageConfig.URL_TTL) / 1000
    );
    return getSignedUrl(
      this._client,
      new GetObjectCommand({ Bucket: this._bucket, Key: key }),
      { expiresIn: Math.min(Math.max(seconds, 1), MAX_URL_SECONDS) }
    );
  }

  public async checkHealth(): Promise<HealthCheckResult> {
    try {
      await this.answered((abortSignal) =>
        this._client.send(new HeadBucketCommand({ Bucket: this._bucket }), {
          abortSignal
        })
      );
      return { success: true };
    } catch (e) {
      return { success: false, message: errorMessage(e) };
    }
  }

  /**
   * Aborts a request the service does not answer within `storage.s3.timeout`. Only the answer is awaited, so the
   * transfer of a file it starts takes as long as its reader does: a socket timeout would end the download of a
   * client reading slowly.
   *
   * @internal
   */
  private async answered<T>(
    request: (abortSignal: AbortSignal) => Promise<T>
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), s3Config.TIMEOUT);
    try {
      return await request(controller.signal);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The object key of a file, or `null` for a name the `local` storage rejects too.
   *
   * @internal
   */
  private resolveKey(fileName: string, action: string): string | null {
    const name = normalizeStoragePath(fileName);
    if (name === null) {
      logger.error({ fileName, action }, 'Rejected invalid storage file path');
      return null;
    }

    const reservedPath = findReservedStoragePath(
      name,
      storageConfig.RESERVED_PATHS
    );
    if (reservedPath !== null) {
      logger.error(
        { fileName, action, reservedPath },
        'Rejected reserved storage file path'
      );
      return null;
    }

    return this._prefix + name;
  }
}

/** The `Range` header of a byte range, none for a whole file, which an empty one needs. */
function byteRange(start: number, end?: number): string | undefined {
  const from = start > 0 ? start : 0;
  if (from === 0 && end === undefined) {
    return undefined;
  }
  return `bytes=${from}-${end ?? ''}`;
}

/** The size of the whole file from the `Content-Range` header of a range of it, i.e. `bytes 2-5/10`. */
function totalSize(contentRange?: string): number | undefined {
  const size = Number(contentRange?.split('/')[1]);
  return Number.isFinite(size) ? size : undefined;
}

/** Whether the service answered that the object does not exist: `NotFound` is a `HEAD` request without an error body. */
function isNotFound(error: unknown): boolean {
  const name = (error as Error | undefined)?.name;
  return name === 'NoSuchKey' || name === 'NotFound';
}

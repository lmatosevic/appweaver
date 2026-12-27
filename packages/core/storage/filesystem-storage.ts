import fsp from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import {
  ContentStream,
  findReservedStoragePath,
  HealthCheckResult,
  IMetricsSource,
  METRICS_SOURCE,
  MetricsSourceConfig,
  MetricsValues,
  createLogger,
  normalizeStoragePath,
  resolveStoragePath,
  Storage
} from '@appweaver/common';
import { filesystemUsage } from '../utils/filesystem-util';
import { storageConfig } from './storage-config';

const logger = createLogger('storage');

export class FilesystemStorage extends Storage implements IMetricsSource {
  static [METRICS_SOURCE] = true;

  /** @internal */
  private readonly _dirPath: string = path.resolve(storageConfig.PATH);

  public async onInit(): Promise<void> {
    const directoryExists = await this.pathExists(this._dirPath);
    if (!directoryExists) {
      await fsp.mkdir(this._dirPath, { recursive: true });
      logger.info(`Storage directory initialized: ${this._dirPath}`);
    }
  }

  public async stream(
    fileName: string,
    start: number = 0,
    end?: number
  ): Promise<ContentStream | null> {
    const filePath = this.resolveFilePath(fileName, 'stream');
    if (!filePath) {
      return null;
    }

    try {
      const { size } = await fsp.stat(filePath);

      const endIndex =
        start >= 0 && !end && end !== 0
          ? size - 1
          : Math.min(end ?? Number.MAX_SAFE_INTEGER, size - 1);

      const fileReadStream = fs.createReadStream(filePath, {
        start,
        end: !Number.isNaN(endIndex) ? endIndex : undefined
      });

      return { stream: fileReadStream, size };
    } catch (e) {
      logger.error(e, `Error streaming file: ${filePath}`);
      return null;
    }
  }

  public async store(fileName: string, data: Readable): Promise<string | null> {
    const filePath = this.resolveFilePath(fileName, 'store');
    if (!filePath) {
      // The stream must still be consumed to prevent request from hanging.
      data.resume();
      return null;
    }

    try {
      await pipeline(data, await this.createFile(filePath));
      return normalizeStoragePath(fileName) ?? fileName;
    } catch (e) {
      logger.error(e, `Error storing file: ${filePath}`);
      // Consumed when the file could not even be opened, as for a rejected path
      if (!data.destroyed) {
        data.resume();
      }
      return null;
    }
  }

  public async delete(fileName: string): Promise<boolean> {
    const filePath = this.resolveFilePath(fileName, 'delete');
    if (!filePath) {
      return false;
    }

    try {
      await fsp.unlink(filePath);
      await this.removeEmptyDirectories(path.dirname(filePath));
      return true;
    } catch (e) {
      logger.error(e, `Error deleting file: ${filePath}`);
      return false;
    }
  }

  public async exists(fileName: string): Promise<boolean> {
    const filePath = this.resolveFilePath(fileName, 'exists');
    if (!filePath) {
      return false;
    }
    return this.pathExists(filePath);
  }

  public async checkHealth(): Promise<HealthCheckResult> {
    try {
      await fsp.access(this._dirPath, fs.constants.R_OK | fs.constants.W_OK);
      return { success: true };
    } catch (e) {
      return { success: false, message: (e as Error).message };
    }
  }

  /** The usage of the filesystem holding the storage directory, the `storage` section of the system metrics. */
  public async collectMetrics(): Promise<MetricsValues> {
    return filesystemUsage(this._dirPath);
  }

  public metricsSourceConfig(): MetricsSourceConfig {
    return { name: 'storage', interval: 10_000 };
  }

  /** @internal */
  private resolveFilePath(fileName: string, action: string): string | null {
    const filePath = resolveStoragePath(this._dirPath, fileName);

    if (!filePath) {
      logger.error({ fileName, action }, 'Rejected invalid storage file path');
      return null;
    }

    const reservedPath = findReservedStoragePath(
      fileName,
      storageConfig.RESERVED_PATHS
    );
    if (reservedPath !== null) {
      logger.error(
        { fileName, action, reservedPath },
        'Rejected reserved storage file path'
      );
      return null;
    }

    return filePath;
  }

  /** @internal */
  private async pathExists(filePath: string): Promise<boolean> {
    try {
      await fsp.access(filePath, fs.constants.F_OK);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Removes the directory of a deleted file and its parents while they are empty, up to the storage directory. A
   * directory that is not empty, i.e. one a concurrent store just wrote into, ends the walk, and no error of it fails
   * the delete of the file.
   *
   * @internal
   */
  private async removeEmptyDirectories(dirPath: string): Promise<void> {
    const rootPath = path.resolve(this._dirPath);
    let current = path.resolve(dirPath);
    while (current.startsWith(rootPath + path.sep)) {
      try {
        // Fails for a directory that is not empty, without reading it first
        await fsp.rmdir(current);
      } catch {
        return;
      }
      current = path.dirname(current);
    }
  }

  /**
   * Opens a file for writing, creating its directory, again when a concurrent delete removed it as empty in between.
   *
   * @internal
   */
  private async createFile(filePath: string): Promise<fs.WriteStream> {
    for (let attempt = 1; ; attempt++) {
      await this.ensureDirectoryExists(filePath);
      try {
        const handle = await fsp.open(filePath, 'w');
        return handle.createWriteStream();
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || attempt >= 3) {
          throw e;
        }
      }
    }
  }

  /** @internal */
  private async ensureDirectoryExists(filePath: string): Promise<void> {
    const dirname = path.dirname(filePath);
    if (!(await this.pathExists(dirname))) {
      await fsp.mkdir(dirname, { recursive: true });
    }
  }
}

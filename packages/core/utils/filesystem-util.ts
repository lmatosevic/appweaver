import fsp from 'node:fs/promises';

/** The usage of a filesystem, in bytes. */
export type FilesystemUsage = {
  /** The size of the filesystem */
  total: number;
  /** The space a process without privileges may still write */
  free: number;
  /** The space in use */
  used: number;
};

/**
 * Reads the usage of the filesystem holding a path.
 *
 * @param {string} path - A path of the filesystem.
 * @return {Promise<FilesystemUsage>} The size, the free space and the space in use, in bytes.
 */
export async function filesystemUsage(path: string): Promise<FilesystemUsage> {
  const stats = await fsp.statfs(path);
  return {
    total: stats.blocks * stats.bsize,
    free: stats.bavail * stats.bsize,
    used: (stats.blocks - stats.bfree) * stats.bsize
  };
}

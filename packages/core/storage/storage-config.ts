import { Type } from 'typebox';
import { defineConfig, Duration } from '@appweaver/common';

export const storageConfig = defineConfig('storage', {
  /** Base directory for file storage. Default: `'./storage'`. */
  PATH: Type.String({ default: './storage' }),
  /** Paths under the storage directory where files cannot be stored. Entries are relative to `STORAGE_PATH`
   *  (directory or file), matched case-insensitively. Default: `['__keys__']`. */
  RESERVED_PATHS: Type.Array(Type.String(), { default: ['__keys__'] }),
  /** File naming pattern for stored files. Default: `'{name}-{hash}.{extension}'`. */
  NAME_PATTERN: Type.String({ default: '{name}-{hash}.{extension}' }),
  /** File storage cache TTL, milliseconds or a duration string. Default: `86400000` (24 hours). */
  CACHE_TTL: Duration({ default: 86400000 }),
  /** How long the URL of a storage serving its files directly (i.e. a signed URL) is valid, milliseconds or a
   *  duration string. Default: `900000` (15 minutes). */
  URL_TTL: Duration({ default: 900000 }),
  /** URL prefix for file access routes. Default: `'/files'`. */
  FILES_ROUTE_PREFIX: Type.String({ default: '/files' }),
  /** Storage provider: `auto` (`local` unless a module of another driver is enabled), `local`, `none`, or the
   * module path of an implementation. Default: `'auto'`. */
  PROVIDER: Type.String({ default: 'auto' })
});

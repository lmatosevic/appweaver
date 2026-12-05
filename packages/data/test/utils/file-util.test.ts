import { configOverrides, ResourceModel } from '@appweaver/common';
import {
  deletedResourceFileFields,
  fileVersioning,
  generateFileName,
  hasFileVersioning,
  sanitizeFilename,
  sanitizeFileSegment,
  sizeInBytes,
  validateFileNamePatterns
} from '../../utils/file-util';

function modelsWithPattern(namePattern: any): Record<string, ResourceModel> {
  return {
    Post: {
      name: 'Post',
      config: { files: { image: { namePattern } } }
    }
  } as unknown as Record<string, ResourceModel>;
}

describe('file-util', () => {
  describe('sanitizeFilename', () => {
    test('removes characters which are invalid in file names', () => {
      expect(sanitizeFilename('in*va?li"d<>|:name.png')).toBe(
        'invalidname.png'
      );
    });

    test('removes control characters', () => {
      const name = `image${String.fromCharCode(0)}${String.fromCharCode(31)}.png`;
      expect(sanitizeFilename(name)).toBe('image.png');
    });

    test('keeps forward slashes, since a file name may be a storage path', () => {
      expect(sanitizeFilename('posts/1/image.png')).toBe('posts/1/image.png');
    });
  });

  describe('sanitizeFileSegment', () => {
    test('strips path separators and traversal', () => {
      expect(sanitizeFileSegment('../../keys/private')).toBe('keysprivate');
      expect(sanitizeFileSegment('keys/private')).toBe('keysprivate');
    });

    test('strips leading dots so hidden files cannot be created', () => {
      expect(sanitizeFileSegment('.env')).toBe('env');
      expect(sanitizeFileSegment('..')).toBe('');
      expect(sanitizeFileSegment('   ..   ')).toBe('');
      expect(sanitizeFileSegment('  .env  ')).toBe('env');
    });

    test('returns an empty string for non string values', () => {
      expect(sanitizeFileSegment(undefined)).toBe('');
      expect(sanitizeFileSegment(null)).toBe('');
    });
  });

  describe('generateFileName', () => {
    test('applies the given pattern', () => {
      expect(generateFileName('image.png', '{name}.{extension}')).toBe(
        'image.png'
      );
    });

    test('keeps directories coming from the pattern', () => {
      const fileName = generateFileName(
        'image.png',
        'photos/{resourceId}/{name}.{extension}',
        { resourceId: 7 }
      );
      expect(fileName).toBe('photos/7/image.png');
    });

    test('does not let an uploaded file name introduce a directory', () => {
      const fileName = generateFileName(
        'keys/private.key',
        '{name}.{extension}'
      );
      expect(fileName).toBe('keysprivate.key');
    });

    test('does not let an uploaded file name traverse the storage root', () => {
      const fileName = generateFileName(
        '../../keys/private.key',
        '{name}.{extension}'
      );
      expect(fileName).not.toContain('..');
      expect(fileName).not.toContain('/');
    });

    test('sanitizes substituted variables', () => {
      const fileName = generateFileName(
        'image.png',
        '{userEmail}-{name}.{extension}',
        {
          userEmail: '../../keys/user@mail.com'
        }
      );
      expect(fileName).toBe('keysuser@mail.com-image.png');
    });

    test('falls back to a safe name when the pattern resolves to nothing', () => {
      expect(generateFileName('image.png', '.')).toBe('image.png');
      expect(generateFileName('../../etc/passwd', '.')).toBe('etcpasswd');
    });

    test('falls back to a generated token when nothing usable remains', () => {
      // Reached only when the original name has no usable characters either,
      // which means there is no extension left to preserve.
      const fileName = generateFileName('   ..   ', '.');
      expect(fileName).toMatch(/^[a-f0-9]+$/);
    });
  });

  describe('validateFileNamePatterns', () => {
    test('accepts patterns outside of the reserved storage paths', () => {
      expect(() =>
        validateFileNamePatterns(
          modelsWithPattern('photos/{resourceId}/{name}.{extension}')
        )
      ).not.toThrow();
      expect(() =>
        validateFileNamePatterns(modelsWithPattern('keys/{name}.{extension}'))
      ).not.toThrow();
    });

    test('rejects a pattern placed under a reserved storage path', () => {
      expect(() =>
        validateFileNamePatterns(
          modelsWithPattern('__keys__/{name}.{extension}')
        )
      ).toThrow(/'Post.image'.*reserved storage path '__keys__'/);
    });

    test('rejects a pattern equal to a reserved storage path', () => {
      expect(() =>
        validateFileNamePatterns(modelsWithPattern('__keys__'))
      ).toThrow(/reserved storage path '__keys__'/);
    });

    test('skips factory function patterns, which are checked on upload', () => {
      expect(() =>
        validateFileNamePatterns(modelsWithPattern(() => 'keys/{name}'))
      ).not.toThrow();
    });

    test('accepts models without file fields', () => {
      expect(() =>
        validateFileNamePatterns({
          Post: { name: 'Post', config: {} }
        } as unknown as Record<string, ResourceModel>)
      ).not.toThrow();
      expect(() => validateFileNamePatterns({})).not.toThrow();
    });
  });

  describe('deletedResourceFileFields', () => {
    const files = {
      avatar: {},
      contract: { onResourceDeleted: 'keep' as const },
      idScan: { onResourceSoftDeleted: 'delete' as const }
    };

    test('removes the files by default on a database delete', () => {
      expect(deletedResourceFileFields(files, false)).toEqual({
        deleted: ['avatar', 'idScan'],
        kept: ['contract']
      });
    });

    test('keeps the files by default on a soft delete', () => {
      expect(deletedResourceFileFields(files, true)).toEqual({
        deleted: ['idScan'],
        kept: ['avatar', 'contract']
      });
    });

    test('returns no fields for a model without files', () => {
      expect(deletedResourceFileFields(undefined, true)).toEqual({
        deleted: [],
        kept: []
      });
    });
  });

  describe('fileVersioning', () => {
    afterEach(() => {
      for (const key of Object.keys(configOverrides)) {
        delete configOverrides[key];
      }
    });

    test('keeps no versions unless enabled', () => {
      expect(fileVersioning({})).toBeUndefined();
      expect(hasFileVersioning({ image: {} })).toBe(false);
    });

    test('takes the limits of the config, overridden by the field', () => {
      configOverrides.STORAGE_VERSIONS_ENABLED = true;
      configOverrides.STORAGE_VERSIONS_MAX_AGE = '1d';

      expect(fileVersioning({})).toEqual({ maxCount: 10, maxAge: 86_400 });
      expect(
        fileVersioning({ versions: { maxCount: 3, maxAge: '1h' } })
      ).toEqual({ maxCount: 3, maxAge: 3_600 });
      expect(fileVersioning({ versions: false })).toBeUndefined();
      expect(fileVersioning(undefined)).toBeUndefined();
    });

    test('reads a max age without a unit as milliseconds, like the config', () => {
      configOverrides.STORAGE_VERSIONS_ENABLED = true;

      expect(fileVersioning({ versions: { maxAge: '86400000' } })).toEqual({
        maxCount: 10,
        maxAge: 86_400
      });
    });

    test('keeps a version without a max age by default', () => {
      configOverrides.STORAGE_VERSIONS_ENABLED = true;

      expect(fileVersioning({})).toEqual({ maxCount: 10, maxAge: undefined });
    });

    test('rejects a max age that is not a duration', () => {
      configOverrides.STORAGE_VERSIONS_ENABLED = true;

      expect(() => fileVersioning({ versions: { maxAge: 'a week' } })).toThrow(
        'not a duration'
      );
    });

    test('finds a field keeping versions', () => {
      configOverrides.STORAGE_VERSIONS_ENABLED = true;

      expect(
        hasFileVersioning({ image: { versions: false }, document: {} })
      ).toBe(true);
      expect(hasFileVersioning({ image: { versions: false } })).toBe(false);
      expect(hasFileVersioning(undefined)).toBe(false);
    });
  });

  describe('sizeInBytes', () => {
    test('reads a size string or a number of bytes', () => {
      expect(sizeInBytes('5MB')).toBe(5 * 1024 ** 2);
      expect(sizeInBytes(2048)).toBe(2048);
      expect(sizeInBytes('big')).toBe(0);
      expect(sizeInBytes()).toBe(0);
    });
  });
});

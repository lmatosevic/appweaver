import { createModel } from '../../../factory/create-model';
import { buildFileUrl, buildOriginalFileInfo } from '../../../utils/file-util';
import { File } from '../../../types/generated';

export default createModel({
  name: 'File',
  // The files a deleted resource keeps are retained for audit, but no longer
  // served, by marking their rows deleted together with the resource
  softDelete: true,
  scalars: {
    name: {
      type: 'string',
      maxLength: 1023,
      unique: true,
      example: 'image_123.png'
    },
    originalName: {
      type: 'string',
      maxLength: 255,
      example: 'image.png'
    },
    mimeType: {
      type: 'string',
      maxLength: 127
    },
    sizeBytes: {
      type: 'int',
      minimum: 0,
      example: 1024
    },
    checksum: {
      type: 'string',
      maxLength: 127,
      example:
        '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'
    },
    title: {
      type: 'string',
      maxLength: 511,
      required: false
    },
    description: {
      type: 'string',
      maxLength: 4095,
      required: false
    },
    resourceField: {
      type: 'string',
      maxLength: 255,
      required: false,
      hidden: true
    },
    resourceName: {
      type: 'string',
      maxLength: 255,
      required: false,
      hidden: true
    },
    // Polymorphic reference without a foreign key, stored as text so a file can
    // belong to a resource with either primary key type
    resourceId: {
      type: 'string',
      maxLength: 36,
      required: false,
      hidden: true
    },
    // The versions of a file, numbered from 1, the current one having no
    // `supersededAt`. Every version after the first one refers to the first
    // version by its id, stored as text like the owning resource id
    version: {
      type: 'int',
      minimum: 1,
      default: 1,
      example: 1
    },
    lineageId: {
      type: 'string',
      maxLength: 36,
      required: false,
      hidden: true
    },
    supersededAt: {
      type: 'dateTime',
      required: false
    },
    // The processing of a file stored as uploaded and processed in the
    // background, unset for a file processed in its upload or not at all
    processingStatus: {
      type: 'enum',
      values: ['pending', 'processing', 'ready', 'failed'],
      required: false
    },
    processingError: {
      type: 'string',
      maxLength: 1023,
      required: false
    },
    processingAttempts: {
      type: 'int',
      minimum: 0,
      default: 0,
      hidden: true
    },
    // The upload kept beside a processed file is a file of its own: the
    // processed file refers to it by its name, and it refers back
    originalFileName: {
      type: 'string',
      maxLength: 1023,
      required: false,
      hidden: true
    },
    originalOf: {
      type: 'string',
      maxLength: 1023,
      required: false,
      hidden: true
    },
    // What the processed file tells about its kept upload, without reading it
    originalFileMimeType: {
      type: 'string',
      maxLength: 127,
      required: false,
      hidden: true
    },
    originalFileSizeBytes: {
      type: 'int',
      minimum: 0,
      required: false,
      hidden: true
    },
    originalFileChecksum: {
      type: 'string',
      maxLength: 127,
      required: false,
      hidden: true
    }
  },
  virtual: {
    url: {
      type: 'string',
      input: {
        type: 'none'
      },
      output: {
        value: (file: File) => buildFileUrl(file)
      }
    },
    // The kept upload of the file, for a file field exposing it
    originalUrl: {
      type: 'string',
      required: false,
      input: {
        type: 'none'
      },
      output: {
        value: (file: File) => buildOriginalFileInfo(file).originalUrl
      }
    },
    originalMimeType: {
      type: 'string',
      required: false,
      example: 'image/png',
      input: {
        type: 'none'
      },
      output: {
        value: (file: File) => buildOriginalFileInfo(file).originalMimeType
      }
    },
    originalSizeBytes: {
      type: 'int',
      required: false,
      example: 4096,
      input: {
        type: 'none'
      },
      output: {
        value: (file: File) => buildOriginalFileInfo(file).originalSizeBytes
      }
    },
    originalChecksum: {
      type: 'string',
      required: false,
      input: {
        type: 'none'
      },
      output: {
        value: (file: File) => buildOriginalFileInfo(file).originalChecksum
      }
    }
  },
  // Leads with the exact match columns, so the prefix also serves lookups
  index: [
    ['resourceName', 'resourceId', 'resourceField'],
    ['lineageId'],
    // The files the recovery of the background processing looks for
    ['processingStatus', 'updatedAt']
  ]
});

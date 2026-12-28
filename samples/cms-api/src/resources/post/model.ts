import { createModel } from '@appweaver/data';
import { UserSingle } from '@/types';

export default createModel({
  name: 'Post',
  softDelete: true,
  scalars: {
    uid: {
      type: 'string',
      unique: true,
      defaultGenerator: 'uuid(7)',
      example: '01a029ee-814e-77ec-bc66-ff36c9966a64'
    },
    title: {
      type: 'string',
      minLength: 3,
      maxLength: 255,
      example: 'Ten trails worth the walk'
    },
    slug: {
      type: 'string',
      unique: true,
      pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$',
      maxLength: 255,
      example: 'ten-trails-worth-the-walk'
    },
    excerpt: {
      type: 'string',
      required: false,
      maxLength: 511
    },
    content: {
      type: 'string',
      required: false,
      maxLength: 65535
    },
    status: {
      type: 'enum',
      values: ['Draft', 'Published', 'Archived'],
      default: 'Draft',
      required: false
    },
    // A future date schedules the draft for the publisher job
    publishedAt: {
      type: 'dateTime',
      required: false
    },
    featured: {
      type: 'boolean',
      default: false
    },
    viewCount: {
      type: 'int',
      default: 0,
      minimum: 0
    },
    seo: {
      type: 'json',
      required: false
    }
  },
  relations: {
    author: {
      model: 'User',
      type: 'manyToOne',
      mappedBy: 'posts',
      required: false,
      onDelete: 'setNull',
      input: {
        type: 'none'
      },
      // Public, so the public view of the user: without the contact details
      // and the account state the user sees on their own account
      output: {
        type: 'always',
        view: 'public'
      }
    },
    // The included parent gives the full breadcrumb: Travel > Trail guides
    category: {
      model: 'Category',
      type: 'manyToOne',
      mappedBy: 'posts',
      required: false,
      onDelete: 'setNull',
      output: {
        type: 'always',
        include: {
          parent: {
            type: 'always',
            maxDepth: 3
          }
        }
      }
    },
    // Matched by slug, so an existing tag is reused instead of duplicated. It is
    // shared by every post, so it is renamed by an admin through its own routes
    tags: {
      model: 'Tag',
      type: 'manyToMany',
      mappedBy: 'posts',
      required: false,
      input: {
        type: 'all',
        uniqueKey: 'slug',
        allowCreate: true
      }
    },
    comments: {
      model: 'Comment',
      type: 'oneToMany',
      mappedBy: 'post',
      required: false,
      input: {
        type: 'none'
      },
      output: {
        type: 'single',
        count: true,
        view: 'public'
      }
    },
    pinnedComment: {
      model: 'Comment',
      type: 'oneToOne',
      mappedBy: 'pinnedIn',
      owner: true,
      required: false,
      onDelete: 'setNull',
      output: {
        type: 'single',
        view: 'public'
      }
    }
  },
  files: {
    coverImage: {
      mimeType: 'image/(jpeg|png|webp)',
      namePattern: 'covers/{name}-{hash}.{extension}',
      maxSize: '5 MB',
      // The upload is kept beside the resized image, never served, to resize it again later
      image: {
        quality: 80,
        maxWidth: 1920,
        keepOriginal: true
      },
      // A new cover image replaces the previous one without keeping it
      versions: false
    },
    galleryImages: {
      output: {
        type: 'single',
        count: true
      },
      array: true,
      mimeType: 'image/*',
      maxSize: '5 MB',
      maxCount: 10,
      // A gallery image replaced by a new one keeps its last two versions
      versions: { maxCount: 3 }
    },
    // The post read aloud, transcoded in the upload to mono speech at an even loudness. The recording is kept and
    // served beside it: the file returns its URL, type, size and checksum
    narration: {
      mimeType: 'audio/*',
      namePattern: 'narrations/{name}-{hash}.{extension}',
      maxSize: '50 MB',
      audio: {
        bitrate: '64k',
        channels: 1,
        normalize: true,
        maxDuration: '30m',
        keepOriginal: true,
        exposeOriginal: true
      },
      versions: false
    },
    // Stored as it is uploaded and transcoded to a 720p MP4 by a job: the file is `pending` until it is `ready`. The
    // upload is kept, never served, to transcode it again later
    video: {
      mimeType: 'video/*',
      namePattern: 'videos/{name}-{hash}.{extension}',
      maxSize: '200 MB',
      video: {
        maxHeight: 720,
        fps: 30,
        bitrate: '2500k',
        maxDuration: '10m',
        keepOriginal: true
      },
      versions: false
    }
  },
  // The shape of the public site: the published posts without their SEO
  // settings and their audit fields
  views: {
    public: {
      read: { omit: ['seo'], audit: false },
      write: { pick: [] }
    }
  },
  create: {
    omit: ['uid', 'viewCount']
  },
  update: {
    omit: ['uid', 'viewCount']
  },
  export: {
    title: {
      headerName: 'Title'
    },
    excerpt: {
      exclude: true
    },
    content: {
      exclude: true
    },
    seo: {
      exclude: true
    },
    publishedAt: {
      headerName: 'Published',
      mapValue: (value: Date) =>
        value ? new Date(value).toISOString().slice(0, 10) : ''
    },
    category: {
      headerName: 'Category',
      mapValue: 'name'
    },
    tags: {
      headerName: 'Tags',
      mapValue: 'name'
    },
    coverImage: {
      headerName: 'Cover Image',
      mapValue: 'originalName'
    },
    galleryImages: {
      headerName: 'Gallery',
      mapValue: 'originalName'
    },
    narration: {
      exclude: true
    },
    video: {
      exclude: true
    },
    // One column, rather than one per field of the related user
    author: {
      headerName: 'Author',
      mapValue: (user: UserSingle | null) =>
        user ? user.displayName || `${user.firstName} ${user.lastName}` : ''
    }
  },
  index: [
    ['status', '-publishedAt'],
    ['categoryId', '-publishedAt'],
    ['-createdAt', '+id'],
    // The default listing of the public routes, which serve the published posts
    ['status', '-createdAt', '+id']
  ]
});

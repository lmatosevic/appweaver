import { createModel } from '@appweaver/data';

export default createModel({
  name: 'Comment',
  softDelete: true,
  id: {
    generator: 'cuid(2)'
  },
  scalars: {
    body: {
      type: 'string',
      minLength: 2,
      maxLength: 4095,
      example: 'Great read, thanks!'
    },
    // Signed-in readers are attributed through createdById instead
    guestName: {
      type: 'string',
      required: false,
      maxLength: 255
    },
    guestEmail: {
      type: 'string',
      required: false,
      format: 'email',
      maxLength: 255,
      example: 'reader@example.com'
    },
    status: {
      type: 'enum',
      values: ['Pending', 'Approved', 'Spam'],
      default: 'Pending',
      required: false
    }
  },
  relations: {
    post: {
      model: 'Post',
      type: 'manyToOne',
      mappedBy: 'comments',
      onDelete: 'cascade',
      // Opting out of the automatic foreign key index
      index: false,
      output: {
        type: 'single'
      }
    },
    pinnedIn: {
      model: 'Post',
      type: 'oneToOne',
      mappedBy: 'pinnedComment',
      required: false,
      input: {
        type: 'none'
      },
      output: {
        type: 'single'
      }
    }
  },
  files: {
    attachment: {
      mimeType: 'text/*',
      maxSize: '1 MB'
    }
  },
  // The shape of the public site: without the email of the guest
  views: {
    public: {
      read: { omit: ['guestEmail', 'status'], audit: false },
      write: { pick: [] }
    }
  },
  create: {
    omit: ['status']
  },
  index: [['status', '-createdAt']]
});

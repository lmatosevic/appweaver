import { createLogger } from '@appweaver/common';
import db from '@db/client';

const logger = createLogger('post');

const include = {
  author: {
    select: { id: true, email: true, firstName: true, lastName: true }
  },
  category: { select: { id: true, name: true } },
  tags: { select: { name: true }, orderBy: { name: 'asc' } }
} as const;

/** The published post of a slug with its author, category, tags and comment count, or null if there is none. */
export async function findPublishedPost(slug: string) {
  return db.post.findFirst({
    where: { slug, status: 'Published', deletedAt: null },
    include: {
      ...include,
      _count: { select: { comments: { where: { status: 'Approved' } } } }
    }
  });
}

/** Every published post, the most recent first. */
export async function findPublishedPosts() {
  return db.post.findMany({
    where: { status: 'Published', deletedAt: null },
    include,
    orderBy: { publishedAt: 'desc' }
  });
}

/**
 * Counts a view of a post, once its page is rendered. Never on a read of the
 * API, which would turn every read into a write and miss the cached ones.
 *
 * The view keeps the `updatedAt` of the post, its version: a view changing it
 * would fail the next update of an editor sending `If-Match`. A view of a post
 * updated since its page was read is not counted, rather than undo the update's
 * version.
 */
export function countView(post: { id: number; updatedAt: Date }): void {
  db.post
    .updateMany({
      where: { id: post.id, updatedAt: post.updatedAt },
      data: { viewCount: { increment: 1 }, updatedAt: post.updatedAt }
    })
    .catch((error) => logger.warn(error, 'Post view count was not raised'));
}

import { ErrorCode, ResourceError, ResourceId } from '@appweaver/common';

/**
 * The entity tag of a resource, its `updatedAt` as a quoted ISO string, so a client sends back either the header or
 * the field it read.
 *
 * @param {Object} resource - The resource.
 * @return {string | undefined} The tag, undefined for a model without `updatedAt`.
 */
export function resourceETag(resource: unknown): string | undefined {
  const updatedAt = (resource as { updatedAt?: Date | string | null } | null)
    ?.updatedAt;
  if (!updatedAt) {
    return undefined;
  }
  const time = new Date(updatedAt);
  return Number.isNaN(time.getTime()) ? undefined : `"${time.toISOString()}"`;
}

/**
 * Checks the version a write is based on against the stored resource: `*` matches any, otherwise the instant of the
 * `updatedAt` it names (a `Date`, an ISO string, or a strong entity tag, or a list of them). A weak tag (`W/`) never
 * matches, since `If-Match` compares the tags strongly (RFC 9110).
 *
 * @param {string} model - The name of the model.
 * @param {ResourceId} id - The id of the resource.
 * @param {Object} current - The stored resource.
 * @param {Date | string} ifMatch - The version the write is based on.
 * @throws {ResourceError} `RESOURCE_PRECONDITION_FAILED` when the resource changed since, or has no `updatedAt`.
 */
export function assertVersion(
  model: string,
  id: ResourceId,
  current: unknown,
  ifMatch: Date | string
): void {
  const tag = resourceETag(current);
  const matched =
    ifMatch instanceof Date
      ? tag === `"${ifMatch.toISOString()}"`
      : matchesAny(ifMatch, tag);
  if (matched) {
    return;
  }
  throw new ResourceError(
    ErrorCode.ResourcePreconditionFailed,
    `${model} ${String(id)} changed since it was read`,
    { model, id, updatedAt: tag ? tag.slice(1, -1) : null }
  );
}

function matchesAny(header: string, tag: string | undefined): boolean {
  return header.split(',').some((value) => {
    const trimmed = value.trim();
    if (trimmed.startsWith('W/')) {
      return false;
    }
    const candidate = trimmed.replace(/^"|"$/g, '');
    if (candidate === '*') {
      return true;
    }
    const time = new Date(candidate);
    return (
      !!tag &&
      !Number.isNaN(time.getTime()) &&
      `"${time.toISOString()}"` === tag
    );
  });
}

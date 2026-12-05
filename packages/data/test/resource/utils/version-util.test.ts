import { ErrorCode } from '@appweaver/common';
import {
  assertVersion,
  resourceETag
} from '../../../resource/utils/version-util';

const updatedAt = new Date('2026-11-01T12:00:00.000Z');
const tag = '"2026-11-01T12:00:00.000Z"';

describe('resourceETag', () => {
  test('quotes the updatedAt of the resource', () => {
    expect(resourceETag({ updatedAt })).toBe(tag);
    expect(resourceETag({ updatedAt: '2026-11-01T13:00:00+01:00' })).toBe(tag);
  });

  test('has none without a valid updatedAt', () => {
    expect(resourceETag({ id: 1 })).toBeUndefined();
    expect(resourceETag({ updatedAt: 'never' })).toBeUndefined();
    expect(resourceETag(null)).toBeUndefined();
  });
});

describe('assertVersion', () => {
  const current = { id: 1, updatedAt };

  test.each([
    ['the tag', tag],
    ['the field', '2026-11-01T12:00:00.000Z'],
    ['one of a list', `"2020-01-01T00:00:00.000Z", ${tag}`],
    ['any version', '*'],
    ['the Date', updatedAt]
  ])('passes for %s', (_, ifMatch) => {
    expect(() => assertVersion('Post', 1, current, ifMatch)).not.toThrow();
  });

  test.each([
    ['an older version', '"2026-11-01T11:59:59.999Z"'],
    ['the weak tag', `W/${tag}`],
    ['a list of weak tags only', `W/"2020-01-01T00:00:00.000Z", W/${tag}`],
    ['an older Date', new Date('2026-11-01T11:00:00.000Z')],
    ['no date', '"abc"']
  ])('fails for %s', (_, ifMatch) => {
    expect(() => assertVersion('Post', 1, current, ifMatch)).toThrow(
      expect.objectContaining({
        code: ErrorCode.ResourcePreconditionFailed,
        details: {
          model: 'Post',
          id: 1,
          updatedAt: '2026-11-01T12:00:00.000Z'
        }
      })
    );
  });

  test('fails a version of a model without updatedAt, unless any', () => {
    expect(() => assertVersion('Tag', 1, { id: 1 }, tag)).toThrow(
      expect.objectContaining({
        details: { model: 'Tag', id: 1, updatedAt: null }
      })
    );
    expect(() => assertVersion('Tag', 1, { id: 1 }, '*')).not.toThrow();
  });
});

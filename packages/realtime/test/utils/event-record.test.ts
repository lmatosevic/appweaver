import { currentAuthUser, runAs } from '@appweaver/core';
import { context } from '@appweaver/core/internal';
import { createModel } from '@appweaver/data';
import { linkModels, resetContext } from '@appweaver/testing';
import { subscriberRecord } from '../../utils/event-record';

const reader = { id: 1, email: 'reader@test.com', roles: [] };
const admin = { id: 2, email: 'admin@test.com', roles: [] };

describe('event-record', () => {
  beforeEach(() => {
    resetContext();
    createModel({
      name: 'User',
      scalars: {
        email: { type: 'string' },
        active: { type: 'boolean' },
        passwordHash: { type: 'string', hidden: true }
      }
    });
    createModel({
      name: 'Post',
      scalars: { title: { type: 'string' } },
      relations: {
        author: { model: 'User', type: 'one', required: false },
        editors: { model: 'User', type: 'many', output: { count: true } }
      }
    } as never);
    linkModels();
    // The admin reads every user, any other user the active ones
    context.resource.services.set('User', {
      inclusionRestrictions: async () =>
        currentAuthUser()?.id === admin.id ? {} : { active: true }
    } as never);
  });

  afterAll(() => {
    resetContext();
  });

  const post = {
    id: 1,
    title: 'Hello',
    author: { id: 3, email: 'a@test.com', active: false, passwordHash: 'x' },
    editors: [
      { id: 4, email: 'e@test.com', active: true },
      { id: 5, email: 'f@test.com', active: false }
    ],
    editorsCount: 2
  };

  describe('subscriberRecord', () => {
    test('keeps the related records the subscriber may read, projected', async () => {
      const record = await runAs(admin, () => subscriberRecord('Post', post));

      expect(record).toEqual({
        id: 1,
        title: 'Hello',
        author: { id: 3, email: 'a@test.com', active: false },
        editors: [
          { id: 4, email: 'e@test.com', active: true },
          { id: 5, email: 'f@test.com', active: false }
        ],
        editorsCount: 2
      });
    });

    test('hides the related records and the counts the policies restrict', async () => {
      const record = await runAs(reader, () => subscriberRecord('Post', post));

      expect(record).toEqual({
        id: 1,
        title: 'Hello',
        author: null,
        editors: [{ id: 4, email: 'e@test.com', active: true }]
      });
    });

    test('restricts a relation read through a view by the policy of the view', async () => {
      createModel(
        {
          name: 'User',
          scalars: { email: { type: 'string' }, active: { type: 'boolean' } },
          views: { public: { read: { omit: ['email'] } } }
        },
        { override: true }
      );
      createModel(
        {
          name: 'Post',
          scalars: { title: { type: 'string' } },
          relations: {
            author: {
              model: 'User',
              type: 'one',
              required: false,
              output: { view: 'public' }
            },
            editors: { model: 'User', type: 'many', output: { count: true } },
            reviewers: {
              model: 'User',
              type: 'many',
              output: { view: 'public', count: true }
            }
          }
        } as never,
        { override: true }
      );
      linkModels();
      const inclusionRestrictions = jest.fn(async (view?: string) =>
        view === 'public' ? { active: true } : {}
      );
      context.resource.services.set('User', { inclusionRestrictions } as never);

      const record = await runAs(reader, () =>
        subscriberRecord('Post', {
          id: 1,
          title: 'Hello',
          author: { id: 3, active: false },
          editors: [{ id: 5, active: false }],
          editorsCount: 1,
          reviewers: [{ id: 6, active: false }],
          reviewersCount: 1
        })
      );

      expect(record).toMatchObject({
        author: null,
        editors: [{ id: 5, active: false }],
        editorsCount: 1,
        reviewers: []
      });
      // The count of the view's relation would tell the hidden records apart
      expect(record).not.toHaveProperty('reviewersCount');
      expect(inclusionRestrictions).toHaveBeenCalledWith('public');
    });

    test('hides a related record only the database could match', async () => {
      context.resource.services.set('User', {
        inclusionRestrictions: async () => ({ posts: { some: { id: 1 } } })
      } as never);

      const record = await runAs(reader, () =>
        subscriberRecord('Post', { ...post, editors: undefined })
      );

      expect(record).toEqual({ id: 1, title: 'Hello', author: null });
    });
  });
});

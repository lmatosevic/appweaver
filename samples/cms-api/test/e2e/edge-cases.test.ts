import { Database } from '@appweaver/common';
import { Application, createApp, inject, injectService } from '@appweaver/core';
import { hashPassword } from '@appweaver/data';
import { resetTestData } from './support/reset';

/**
 * The edge cases the other suites leave out, against the real database: concurrent writes,
 * ties in a sort, null against empty, dates with an offset, case-insensitive matching, and tokens outliving a change
 * of their user. A test asserting a behavior changed in 3.0 says so.
 */
describe('Edge cases', () => {
  let app: Application;
  let posts: any;
  let tags: any;
  let users: any;

  const request = async (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: any,
    headers: Record<string, string> = {}
  ) => {
    const response = await app.server.inject({
      method,
      url,
      payload,
      headers
    });
    const json = response.headers['content-type']?.includes('json');
    return {
      status: response.statusCode,
      body: json ? response.json() : response.body
    };
  };

  /** Creates a user with the given roles and signs them in. */
  const signIn = async (
    email: string,
    roles: string[] = ['Admin']
  ): Promise<{ id: number; tokens: any; auth: Record<string, string> }> => {
    const password = 'EdgeCases!Pass1';
    await users.client.deleteMany({ where: { email } });
    const user = await users.client.create({
      data: {
        firstName: 'Edge',
        lastName: 'Cases',
        email,
        passwordHash: await hashPassword(password),
        roles: {
          connectOrCreate: roles.map((name) => ({
            where: { name },
            create: { name }
          }))
        }
      }
    });
    const { body: tokens } = await request('POST', '/auth/login', {
      username: email,
      password
    });
    return {
      id: user.id,
      tokens,
      auth: { authorization: `Bearer ${tokens.accessToken}` }
    };
  };

  const createPost = (data: Record<string, unknown>) =>
    posts.create({ title: 'Edge case', status: 'Published', ...data });

  beforeAll(async () => {
    app = await createApp();
    posts = injectService('Post');
    tags = injectService('Tag');
    users = injectService('User');
  }, 30_000);

  afterAll(async () => {
    await app.stop();
  });

  afterAll(resetTestData, 10_000);

  beforeEach(async () => {
    await posts.client.deleteMany({});
    await tags.client.deleteMany({});
  });

  describe('concurrent writes', () => {
    test('rejects all but one of the concurrent creates of a unique value with a 409', async () => {
      const { auth } = await signIn('edge-unique@example.com');

      const responses = await Promise.all(
        Array.from({ length: 8 }, () =>
          request('POST', '/api/tags', { name: 'Race', slug: 'race' }, auth)
        )
      );

      const statuses = responses.map((response) => response.status).sort();
      expect(statuses).toEqual([201, 409, 409, 409, 409, 409, 409, 409]);
      for (const response of responses.filter((r) => r.status === 409)) {
        expect(response.body.code).toBe('DATABASE_UNIQUE_VIOLATION');
      }
      expect(await tags.client.count()).toBe(1);
      // The first requests of the file compile the schemas of their routes
    }, 20_000);

    // A lost update without If-Match: the last write wins
    test('applies two concurrent updates of one field, the last write winning', async () => {
      const { auth } = await signIn('edge-update@example.com');
      const post = await createPost({ slug: 'concurrent' });

      const responses = await Promise.all(
        ['First title', 'Second title'].map((title) =>
          request('PATCH', `/api/posts/${post.id}`, { title }, auth)
        )
      );

      expect(responses.map((response) => response.status)).toEqual([200, 200]);
      const stored = await posts.client.findUnique({ where: { id: post.id } });
      expect(['First title', 'Second title']).toContain(stored.title);
    });

    test('rejects the update of a version changed since with If-Match', async () => {
      const { auth } = await signIn('edge-if-match@example.com');
      const post = await createPost({ slug: 'if-match' });
      const version = `"${new Date(post.updatedAt).toISOString()}"`;

      const responses = await Promise.all(
        ['First title', 'Second title'].map((title) =>
          request(
            'PATCH',
            `/api/posts/${post.id}`,
            { title },
            { ...auth, 'if-match': version }
          )
        )
      );

      expect(responses.map((response) => response.status).sort()).toEqual([
        200, 412
      ]);
      const failed = responses.find((response) => response.status === 412)!;
      expect(failed.body.code).toBe('RESOURCE_PRECONDITION_FAILED');
    });

    test('keeps both concurrent updates of different fields', async () => {
      const { auth } = await signIn('edge-fields@example.com');
      const post = await createPost({ slug: 'fields', featured: false });

      await Promise.all([
        request('PATCH', `/api/posts/${post.id}`, { title: 'Renamed' }, auth),
        request('PATCH', `/api/posts/${post.id}`, { featured: true }, auth)
      ]);

      const stored = await posts.client.findUnique({ where: { id: post.id } });
      expect(stored).toMatchObject({ title: 'Renamed', featured: true });
    });
  });

  describe('query', () => {
    test('pages through the ties of a sort without a duplicate or a gap', async () => {
      for (let i = 0; i < 25; i++) {
        await createPost({ slug: `tie-${i}`, featured: true });
      }

      const seen: number[] = [];
      for (let page = 1; page <= 3; page++) {
        const result = await posts.query({
          sort: 'featured',
          page,
          size: 10,
          totalCount: false
        });
        seen.push(...result.items.map((item: any) => item.id));
      }

      expect(seen).toHaveLength(25);
      expect(new Set(seen).size).toBe(25);
    });

    test('tells a null value from an empty string', async () => {
      await createPost({ slug: 'null-excerpt', excerpt: null });
      await createPost({ slug: 'empty-excerpt', excerpt: '' });
      await createPost({ slug: 'some-excerpt', excerpt: 'Some' });

      const slugs = async (filter: object) =>
        (await posts.query({ filter, sort: 'slug', totalCount: false })).items
          .map((item: any) => item.slug)
          .sort();

      expect(await slugs({ excerpt: null })).toEqual(['null-excerpt']);
      expect(await slugs({ excerpt: '' })).toEqual(['empty-excerpt']);
      expect(await slugs({ excerpt: { _exists: true } })).toEqual([
        'empty-excerpt',
        'some-excerpt'
      ]);
    });

    test('compares the dates of another time zone by their instant', async () => {
      await createPost({
        slug: 'offset',
        publishedAt: '2026-03-01T10:00:00+02:00'
      });

      const stored = await posts.client.findFirst({
        where: { slug: 'offset' }
      });
      expect(stored.publishedAt.toISOString()).toBe('2026-03-01T08:00:00.000Z');

      const matched = async (filter: object) =>
        (await posts.query({ filter, totalCount: false })).items.length;
      expect(
        await matched({ publishedAt: { _gte: '2026-03-01T09:00:00+01:00' } })
      ).toBe(1);
      expect(
        await matched({ publishedAt: { _gt: '2026-03-01T09:00:00+01:00' } })
      ).toBe(0);
    });

    // SQLite compares ASCII without case in LIKE, and has no insensitive mode for the others
    test('matches without case with _like and _ilike on SQLite', async () => {
      await createPost({ slug: 'case', title: 'Trails of the North' });

      const titles = async (filter: object) =>
        (await posts.query({ filter, totalCount: false })).items.map(
          (item: any) => item.title
        );

      expect(await titles({ title: { _like: '%TRAILS%' } })).toEqual([
        'Trails of the North'
      ]);
      expect(await titles({ title: { _ilike: '%trails%' } })).toEqual([
        'Trails of the North'
      ]);
    });
  });

  describe('tokens outliving a change of their user', () => {
    test('denies the admin routes as soon as the role is removed', async () => {
      const { id, auth } = await signIn('edge-role@example.com', [
        'Admin',
        'User'
      ]);
      expect(
        (await request('POST', '/api/posts/export', {}, auth)).status
      ).toBe(200);

      const role = await inject<any>(Database)
        .client()
        .role.findFirst({
          where: { name: 'User' }
        });
      await users.update(id, { roles: [role.id] });

      expect(
        (await request('POST', '/api/posts/export', {}, auth)).status
      ).toBe(403);
    });

    test('keeps a user whose role is deleted, without the role', async () => {
      const { id, auth } = await signIn('edge-deleted-role@example.com', [
        'Admin',
        'EdgeDeleted'
      ]);

      await inject<any>(Database)
        .client()
        .role.delete({ where: { name: 'EdgeDeleted' } });

      const me = await request('GET', '/auth/me', undefined, auth);
      expect(me.status).toBe(200);
      const user = await users.find(id, { include: { roles: true } });
      expect(user.roles.map((role: any) => role.name)).toEqual(['Admin']);
    });

    test('rejects the token of a disabled user', async () => {
      const { id, auth } = await signIn('edge-disabled@example.com');

      await users.update(id, { enabled: false });

      expect((await request('GET', '/auth/me', undefined, auth)).status).toBe(
        401
      );
    });

    // A replaced refresh token is still accepted for 15 seconds, for the refreshes concurrent with its own
    test('rejects a refresh token used again after its concurrent refreshes', async () => {
      const { tokens } = await signIn('edge-refresh@example.com');
      const refresh = () =>
        request('POST', '/auth/refresh', undefined, {
          authorization: `Bearer ${tokens.refreshToken}`
        });

      expect((await refresh()).status).toBe(200);
      expect((await refresh()).status).toBe(200);
      const clock = jest
        .spyOn(Date, 'now')
        .mockReturnValue(Date.now() + 16_000);
      const reused = await refresh();
      clock.mockRestore();
      expect(reused.status).toBe(401);
      expect(reused.body.code).toBe('AUTH_REFRESH_TOKEN_REUSED');
    });

    test('lists the sessions of a user and ends one of them', async () => {
      const email = 'edge-sessions@example.com';
      const { tokens, auth } = await signIn(email);
      const login = await request(
        'POST',
        '/auth/login',
        { username: email, password: 'EdgeCases!Pass1' },
        { 'user-agent': 'Second device' }
      );

      const list = await request('GET', '/auth/sessions', undefined, auth);
      expect(list.status).toBe(200);
      expect(list.body.sessions).toHaveLength(2);
      const other = list.body.sessions.find((session: any) => !session.current);
      expect(other.label).toBe('Second device');

      // The refresh token of an ended session is refused, the one of the other session is not
      expect(
        (await request('DELETE', `/auth/sessions/${other.id}`, undefined, auth))
          .status
      ).toBe(204);
      const ended = await request('POST', '/auth/refresh', undefined, {
        authorization: `Bearer ${login.body.refreshToken}`
      });
      expect(ended.status).toBe(401);
      expect(ended.body.code).toBe('AUTH_INVALID_TOKEN');
      expect(
        (
          await request('POST', '/auth/refresh', undefined, {
            authorization: `Bearer ${tokens.refreshToken}`
          })
        ).status
      ).toBe(200);

      // A session of someone else is not found
      const stranger = await signIn('edge-sessions-other@example.com');
      const current = list.body.sessions.find(
        (session: any) => session.current
      );
      expect(
        (
          await request(
            'DELETE',
            `/auth/sessions/${current.id}`,
            undefined,
            stranger.auth
          )
        ).status
      ).toBe(404);

      // A logout signs the user out of every session
      await request('POST', '/auth/logout', undefined, stranger.auth);
      const fresh = await request('POST', '/auth/login', {
        username: 'edge-sessions-other@example.com',
        password: 'EdgeCases!Pass1'
      });
      const after = await request('GET', '/auth/sessions', undefined, {
        authorization: `Bearer ${fresh.body.accessToken}`
      });
      expect(after.body.sessions).toHaveLength(1);
      expect(after.body.sessions[0].current).toBe(true);
    });
  });
});

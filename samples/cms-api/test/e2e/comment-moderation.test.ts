import { Application, createApp, inject, injectService } from '@appweaver/core';
import { Database } from '@appweaver/common';
import { hashPassword } from '@appweaver/data';
import { resetTestData } from './support/reset';

/**
 * Anyone comments a post, an admin moderates the comments, and the public site
 * serves the approved ones without the email of their guest.
 */
describe('Comment moderation', () => {
  let app: Application;
  let comments: any;
  let posts: any;
  let admin: Record<string, string>;
  let member: Record<string, string>;

  const request = (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
    headers?: Record<string, string>
  ) => app.server.inject({ method, url: `/api${url}`, payload, headers });

  const signIn = async (role: string) => {
    const email = `${role.toLowerCase()}.comments@example.com`;
    const password = 'C0mments!Pass';
    await inject<any>(Database)
      .client()
      .user.create({
        data: {
          firstName: role,
          lastName: 'Comments',
          email,
          passwordHash: await hashPassword(password),
          roles: {
            connectOrCreate: { where: { name: role }, create: { name: role } }
          }
        }
      });
    const response = await app.server.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { username: email, password }
    });
    return { authorization: `Bearer ${response.json().accessToken}` };
  };

  let post: any;
  let pending: any;
  let approved: any;

  beforeAll(async () => {
    app = await createApp();
    comments = injectService('Comment');
    posts = injectService('Post');
    admin = await signIn('Admin');
    member = await signIn('User');

    post = await posts.create({
      title: 'Moderated',
      slug: 'moderated',
      status: 'Published'
    });
    const guest = (body: string) =>
      comments.create({
        body,
        guestName: 'Ana',
        guestEmail: 'ana@example.com',
        post: post.id
      });
    pending = await guest('Waiting');
    approved = await guest('Shown');
    await comments.update(approved.id, { status: 'Approved' });
  }, 30_000);

  afterAll(async () => {
    await app.stop();
  });

  afterAll(resetTestData, 10_000);

  test('takes the comment of a guest as pending', async () => {
    const response = await request('POST', '/comments', {
      body: 'From a guest',
      guestName: 'Ben',
      guestEmail: 'ben@example.com',
      post: post.id
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().status).toBe('Pending');
    await comments.client.delete({ where: { id: response.json().id } });
  });

  test('serves the approved comments without the email of the guest', async () => {
    const listed = await request('POST', '/public/comments/query', {});
    const [comment, ...others] = listed.json().items;

    expect(others).toEqual([]);
    expect(comment).toMatchObject({ id: approved.id, guestName: 'Ana' });
    expect(comment).not.toHaveProperty('guestEmail');
    expect(
      (await request('GET', `/public/comments/${pending.id}`)).statusCode
    ).toBe(404);
    expect(
      (
        await request('POST', '/public/comments/query', {
          filter: { guestEmail: { _starts: 'a' } }
        })
      ).statusCode
    ).toBe(400);
  });

  test('includes only the approved comments in a public post', async () => {
    const found = (await request('GET', `/posts/${post.id}`)).json();

    expect(found.comments.map((comment: any) => comment.id)).toEqual([
      approved.id
    ]);
    expect(found.comments[0]).not.toHaveProperty('guestEmail');
    expect(found.commentsCount).toBe(1);
  });

  test('is for an admin only', async () => {
    const url = `/comments/${approved.id}`;
    const change = { body: 'Changed' };

    for (const headers of [undefined, member]) {
      const status = headers ? 403 : 401;
      const responses = [
        await request('POST', '/comments/query', {}, headers),
        await request('GET', url, undefined, headers),
        await request('PATCH', url, change, headers),
        await request('DELETE', url, undefined, headers),
        await request('POST', `${url}/delete-files`, {}, headers)
      ];
      expect(responses.map((response) => response.statusCode)).toEqual(
        responses.map(() => status)
      );
    }

    const queue = await request(
      'POST',
      '/comments/query',
      { filter: { status: 'Pending' } },
      admin
    );
    expect(queue.json().items).toMatchObject([
      { id: pending.id, guestEmail: 'ana@example.com' }
    ]);
  });

  test('never renames a tag through a post', async () => {
    const tag = await injectService('Tag').create({
      name: 'Hiking',
      slug: 'hiking'
    });
    const created = await request(
      'POST',
      '/posts',
      {
        title: 'Tagged',
        slug: 'tagged',
        tags: [{ name: 'Renamed', slug: 'hiking' }]
      },
      member
    );
    expect(created.json().tags).toMatchObject([{ id: tag.id, name: 'Hiking' }]);

    const renamed = await request(
      'PATCH',
      `/posts/${created.json().id}`,
      { tags: [{ id: tag.id, name: 'Renamed' }] },
      member
    );

    expect(renamed.statusCode).toBe(400);
    expect(await injectService('Tag').find(tag.id)).toMatchObject({
      name: 'Hiking'
    });
  });

  test('shows an author their own draft', async () => {
    const draft = (
      await request('POST', '/posts', { title: 'Mine', slug: 'mine' }, member)
    ).json();
    const url = `/posts/${draft.id}`;

    expect((await request('GET', url, undefined, member)).statusCode).toBe(200);
    expect((await request('GET', url, undefined, admin)).statusCode).toBe(200);
    expect((await request('GET', url)).statusCode).toBe(404);
  });
});

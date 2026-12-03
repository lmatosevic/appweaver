import { Application, createApp, injectService } from '@appweaver/core';
import { resetTestData } from './support/reset';

/**
 * Reads the posts through their public view (`views.public` of the Post model): its own routes under
 * `/api/public/posts`, its narrower shape, the author through the public view of the User model, and the policy of
 * the view serving the published posts only.
 */
describe('Public view of the posts', () => {
  let app: Application;
  let published: any;

  const request = async (
    method: 'GET' | 'POST',
    url: string,
    payload?: any
  ) => {
    const response = await app.server.inject({ method, url, payload });
    return { status: response.statusCode, body: response.json() };
  };

  beforeAll(async () => {
    app = await createApp();
    const posts = injectService('Post') as any;
    const author = await injectService('User').client.create({
      data: {
        firstName: 'Vera',
        lastName: 'View',
        email: 'vera@public-view.test',
        phone: '+385911234567'
      }
    });
    published = await posts.client.create({
      data: {
        title: 'Seen by everyone',
        slug: 'public-view-published',
        status: 'Published',
        seo: { title: 'SEO' },
        authorId: author.id
      }
    });
    await posts.client.create({
      data: {
        title: 'Not yet',
        slug: 'public-view-draft',
        status: 'Draft',
        authorId: author.id
      }
    });
  }, 20_000);

  afterAll(async () => {
    await app.stop();
  });

  afterAll(resetTestData, 10_000);

  test('reads a post in the shape of the view, its author public', async () => {
    const { status, body } = await request(
      'GET',
      `/api/public/posts/${published.id}`
    );

    expect(status).toBe(200);
    expect(body).toMatchObject({ id: published.id, title: 'Seen by everyone' });
    expect(body).not.toHaveProperty('seo');
    expect(body).not.toHaveProperty('createdAt');
    expect(body.author).toMatchObject({ firstName: 'Vera' });
    expect(body.author).not.toHaveProperty('email');
    expect(body.author).not.toHaveProperty('phone');
  });

  test('serves the published posts only', async () => {
    const { body } = await request('POST', '/api/public/posts/query', {
      filter: { slug: { _starts: 'public-view-' } }
    });

    expect(body.items.map((post: any) => post.slug)).toEqual([
      'public-view-published'
    ]);
  });

  test('filters by the fields of the view only', async () => {
    const { status } = await request('POST', '/api/public/posts/query', {
      filter: { createdAt: { _gt: '2026-01-01T00:00:00.000Z' } }
    });

    expect(status).toBe(400);
  });
});

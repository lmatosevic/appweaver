import { Application, createApp, injectService } from '@appweaver/core';
import { resetTestData } from './support/reset';

/**
 * The full-text search of the posts against the real database (`textSearch:
 * { mode: 'fts' }`): every word of the text matched as a prefix in the title,
 * the excerpt or the content, through the index kept in line with the writes.
 */
describe('Text search', () => {
  let app: Application;
  let posts: any;

  const search = async (searchText: string): Promise<string[]> =>
    (await posts.query({ filter: { searchText } })).items.map(
      (post: any) => post.slug
    );

  beforeAll(async () => {
    app = await createApp();
    posts = injectService('Post');

    await posts.client.deleteMany({});
    await posts.create({
      title: 'Walking the Velebit trail',
      slug: 'velebit-trail',
      excerpt: 'Five days along the coast'
    });
    await posts.create({
      title: 'Island hopping',
      slug: 'island-hopping',
      content: 'Ferries from Split to Vis'
    });
  });

  afterAll(async () => {
    await app.stop();
  });

  afterAll(resetTestData, 10_000);

  test('matches the title', async () => {
    expect(await search('Velebit')).toEqual(['velebit-trail']);
  });

  test('matches the other indexed fields', async () => {
    expect(await search('coast')).toEqual(['velebit-trail']);
    expect(await search('Ferries')).toEqual(['island-hopping']);
  });

  test('ignores the case of the searched text', async () => {
    expect(await search('ISLAND')).toEqual(['island-hopping']);
  });

  test('matches nothing for an unknown text', async () => {
    expect(await search('Dubrovnik')).toEqual([]);
  });

  test('matches every word as a prefix, the punctuation ignored', async () => {
    expect(await search('Vele')).toEqual(['velebit-trail']);
    expect(await search('ferries, split!')).toEqual(['island-hopping']);
    expect(await search('ferries velebit')).toEqual([]);
    expect(await search('"*:()')).toHaveLength(2);
  });

  test('follows the updates and the deletes of the posts', async () => {
    const post = await posts.create({
      title: 'Lighthouse weekend',
      slug: 'lighthouse-weekend'
    });
    expect(await search('lighthouse')).toEqual(['lighthouse-weekend']);

    await posts.update(post.id, { title: 'Harbour weekend' });
    expect(await search('lighthouse')).toEqual([]);
    expect(await search('harbour')).toEqual(['lighthouse-weekend']);

    await posts.client.delete({ where: { id: post.id } });
    expect(await search('harbour')).toEqual([]);
  });
});

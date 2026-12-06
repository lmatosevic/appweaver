import { ResourceClient } from '../../../clients/modules/resource-client';
import { ClientError } from '../../../errors';
import { BulkResponse } from '../../../types';
import { createStubClient } from '../../fixtures/stub-client';

type TestResource = any;

describe('resource-client', () => {
  const basePath = '/api/posts';

  const createResource = (result?: Parameters<typeof createStubClient>[0]) => {
    const stub = createStubClient(result);
    return {
      stub,
      resource: new ResourceClient<TestResource>(stub.client, basePath)
    };
  };

  describe('find', () => {
    test('requests a single record by id', async () => {
      const { stub, resource } = createResource({ data: { id: 7 } });

      await expect(resource.find(7)).resolves.toEqual({ id: 7 });
      expect(stub.lastCall()).toMatchObject({
        method: 'get',
        path: '/api/posts/{id}'
      });
      expect(stub.lastCall().params.params.path).toEqual({ id: 7 });
    });

    test('keeps additional request options and params', async () => {
      const { stub, resource } = createResource();

      await resource.find(7, {
        params: { query: { include: 'author' } },
        headers: { 'x-test': '1' }
      });

      expect(stub.lastCall().params.params).toEqual({
        query: { include: 'author' },
        path: { id: 7 }
      });
      expect(stub.lastCall().params.headers).toEqual({ 'x-test': '1' });
    });
  });

  describe('raw', () => {
    test('resolves to the data and the response of the same request', async () => {
      const response = new Response(null, { status: 200 });
      const { stub, resource } = createResource({ data: { id: 7 }, response });

      const result = await resource.raw.find(7, { headers: { 'x-test': '1' } });

      expect(result).toEqual({ data: { id: 7 }, error: undefined, response });
      expect(stub.lastCall()).toMatchObject({
        method: 'get',
        path: '/api/posts/{id}'
      });
      expect(stub.lastCall().params.params.path).toEqual({ id: 7 });
      expect(stub.lastCall().params.headers).toEqual({ 'x-test': '1' });
    });

    test('resolves to the error of a failed response without throwing', async () => {
      const error = { detail: 'Not found', code: 'NOT_FOUND', status: 404 };
      const response = new Response(null, { status: 404 });
      const { resource } = createResource({ error, response });

      const result = await resource.raw.delete(7);

      expect(result.data).toBeUndefined();
      expect(result.error).toEqual(error);
      expect(result.response.status).toBe(404);
    });

    test('sends the criteria of a GET query as query parameters', async () => {
      const stub = createStubClient({ data: { items: [] } });
      const resource = new ResourceClient<TestResource>(stub.client, basePath, {
        query: 'get'
      });

      const result = await resource.raw.query({ size: 5 });

      expect(result.data).toEqual({ items: [] });
      expect(stub.lastCall()).toMatchObject({
        method: 'get',
        path: '/api/posts/query'
      });
      expect(stub.lastCall().params.params.query).toEqual({ size: 5 });
    });

    test('resolves to the file of an export', async () => {
      const response = new Response('id,title\n1,First', {
        status: 200,
        headers: {
          'Content-Type': 'text/csv',
          'Content-Disposition': 'attachment; filename="posts.csv"'
        }
      });
      const { resource } = createResource({ response });

      const result = await resource.raw.export({ format: 'csv' });

      expect(result.response).toBe(response);
      expect(result.error).toBeUndefined();
      expect(result.data?.fileName).toBe('posts.csv');
      await expect(result.data?.text()).resolves.toBe('id,title\n1,First');
    });

    test('resolves to the error of a failed export without throwing', async () => {
      const error = { detail: 'Export failed', code: 'EXPORT_FAILED' };
      const { resource } = createResource({
        error,
        response: new Response(null, { status: 500 })
      });

      const result = await resource.raw.export({});

      expect(result.data).toBeUndefined();
      expect(result.error).toEqual(error);
      expect(result.response.status).toBe(500);
    });

    test('leaves the operations of the client itself resolving to the data', async () => {
      const { resource } = createResource({
        data: { id: 7 },
        error: { detail: 'Export failed' },
        response: new Response(null, { status: 500 })
      });

      expect(resource.raw).toBe(resource.raw);
      await resource.raw.find(7);

      await expect(resource.find(7)).resolves.toEqual({ id: 7 });
      await expect(resource.export({})).rejects.toThrow(ClientError);
    });
  });

  describe('query', () => {
    test('posts the query request to the query path', async () => {
      const { stub, resource } = createResource({ data: { items: [] } });

      await resource.query({ page: 1, size: 10 });

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/posts/query'
      });
      expect(stub.lastCall().params.body).toEqual({ page: 1, size: 10 });
    });
  });

  describe('aggregate', () => {
    test('posts the aggregation request to the aggregate path', async () => {
      const { stub, resource } = createResource();

      await resource.aggregate({ count: true });

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/posts/aggregate'
      });
      expect(stub.lastCall().params.body).toEqual({ count: true });
    });
  });

  describe('GET methods', () => {
    const createGetResource = () => {
      const stub = createStubClient({ data: { items: [] } });
      return {
        stub,
        resource: new ResourceClient<TestResource>(stub.client, basePath, {
          query: 'get',
          aggregate: 'get'
        })
      };
    };

    test('sends the query criteria as query parameters', async () => {
      const { stub, resource } = createGetResource();

      await resource.query({
        filter: { views: { _gte: 10 } },
        page: 2,
        size: 20,
        sort: '-createdAt,id',
        totalCount: false
      });

      expect(stub.lastCall()).toMatchObject({
        method: 'get',
        path: '/api/posts/query'
      });
      expect(stub.lastCall().params.body).toBeUndefined();
      expect(stub.lastCall().params.params.query).toEqual({
        filter: '{"views":{"_gte":10}}',
        page: 2,
        size: 20,
        sort: '-createdAt,id',
        totalCount: false
      });
    });

    test('encodes a sort object as JSON', async () => {
      const { stub, resource } = createGetResource();

      await resource.query({ sort: { views: 'desc' } });

      expect(stub.lastCall().params.params.query).toEqual({
        sort: '{"views":"desc"}'
      });
    });

    test('leaves out the missing and null criteria', async () => {
      const { stub, resource } = createGetResource();

      await resource.query({ filter: undefined, cursor: null, size: 5 });

      expect(stub.lastCall().params.params.query).toEqual({ size: 5 });
    });

    test('keeps additional request options and query params', async () => {
      const { stub, resource } = createGetResource();

      await resource.query(
        { size: 5 },
        { params: { query: { trace: '1' } }, headers: { 'x-test': '1' } }
      );

      expect(stub.lastCall().params.params.query).toEqual({
        trace: '1',
        size: 5
      });
      expect(stub.lastCall().params.headers).toEqual({ 'x-test': '1' });
    });

    test('sends the aggregation criteria as query parameters', async () => {
      const { stub, resource } = createGetResource();

      await resource.aggregate({
        select: { views: { sum: true } },
        dateField: 'createdAt',
        interval: '1d'
      });

      expect(stub.lastCall()).toMatchObject({
        method: 'get',
        path: '/api/posts/aggregate'
      });
      expect(stub.lastCall().params.params.query).toEqual({
        select: '{"views":{"sum":true}}',
        dateField: 'createdAt',
        interval: '1d'
      });
    });

    test('configures the query and aggregate methods independently', async () => {
      const stub = createStubClient();
      const resource = new ResourceClient<TestResource>(stub.client, basePath, {
        aggregate: 'get'
      });

      await resource.query({ size: 5 });
      expect(stub.lastCall().method).toBe('post');
      expect(stub.lastCall().params.body).toEqual({ size: 5 });

      await resource.aggregate({ select: {} });
      expect(stub.lastCall().method).toBe('get');
    });
  });

  describe('create', () => {
    test('posts the record to the base path', async () => {
      const { stub, resource } = createResource();

      await resource.create({ title: 'First' });

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/posts'
      });
      expect(stub.lastCall().params.body).toEqual({ title: 'First' });
    });
  });

  describe('update', () => {
    test('patches the record with the id of the payload in the path only', async () => {
      const { stub, resource } = createResource();

      await resource.update({ id: 3, title: 'Updated' });

      expect(stub.lastCall()).toMatchObject({
        method: 'patch',
        path: '/api/posts/{id}'
      });
      expect(stub.lastCall().params.params.path).toEqual({ id: 3 });
      expect(stub.lastCall().params.body).toEqual({ title: 'Updated' });
    });
  });

  describe('replace', () => {
    test('puts the record with the id of the payload in the path only', async () => {
      const { stub, resource } = createResource();

      await resource.replace({ id: 4, title: 'Replaced' });

      expect(stub.lastCall()).toMatchObject({
        method: 'put',
        path: '/api/posts/{id}'
      });
      expect(stub.lastCall().params.params.path).toEqual({ id: 4 });
      expect(stub.lastCall().params.body).toEqual({ title: 'Replaced' });
    });
  });

  describe('bulkCreate', () => {
    test('posts the records to the bulk path', async () => {
      const { stub, resource } = createResource({
        data: [
          { id: 1, title: 'One' },
          { id: 2, title: 'Two' }
        ]
      });

      const response = await resource.bulkCreate([
        { title: 'One' },
        { title: 'Two' }
      ]);

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/posts/bulk'
      });
      expect(stub.lastCall().params.body).toEqual([
        { title: 'One' },
        { title: 'Two' }
      ]);
      expect(response).toEqual([
        { id: 1, title: 'One' },
        { id: 2, title: 'Two' }
      ]);
    });

    test('resolves the count of a server returning no records', async () => {
      const { resource } = createResource({
        data: { success: true, count: 2 }
      });

      const response = await resource.bulkCreate<BulkResponse>([
        { title: 'One' },
        { title: 'Two' }
      ]);

      expect(response.count).toBe(2);
    });
  });

  describe('bulkUpdate', () => {
    test('patches the items to the bulk path', async () => {
      const { stub, resource } = createResource();

      await resource.bulkUpdate([{ id: 1, data: { title: 'One' } }]);

      expect(stub.lastCall()).toMatchObject({
        method: 'patch',
        path: '/api/posts/bulk'
      });
      expect(stub.lastCall().params.body).toEqual([
        { id: 1, data: { title: 'One' } }
      ]);
    });
  });

  describe('bulkReplace', () => {
    test('puts the items to the bulk path', async () => {
      const { stub, resource } = createResource();

      await resource.bulkReplace([{ id: 1, data: { title: 'One' } }]);

      expect(stub.lastCall()).toMatchObject({
        method: 'put',
        path: '/api/posts/bulk'
      });
    });
  });

  describe('bulkDelete', () => {
    test('deletes the ids sent in the body of the bulk path', async () => {
      const { stub, resource } = createResource();

      await resource.bulkDelete([1, 2]);

      expect(stub.lastCall()).toMatchObject({
        method: 'delete',
        path: '/api/posts/bulk'
      });
      expect(stub.lastCall().params.body).toEqual([1, 2]);
    });
  });

  describe('delete', () => {
    test('deletes the record by id', async () => {
      const { stub, resource } = createResource();

      await resource.delete(9);

      expect(stub.lastCall()).toMatchObject({
        method: 'delete',
        path: '/api/posts/{id}'
      });
      expect(stub.lastCall().params.params.path).toEqual({ id: 9 });
    });
  });

  describe('export', () => {
    test('requests the export as a stream and returns a file response', async () => {
      const response = new Response('id,title\n1,First', {
        status: 200,
        headers: {
          'Content-Type': 'text/csv',
          'Content-Length': '16',
          'Content-Disposition': 'attachment; filename="posts.csv"'
        }
      });
      const { stub, resource } = createResource({ response });

      const file = await resource.export({ format: 'csv' });

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/posts/export'
      });
      expect(stub.lastCall().params.parseAs).toBe('stream');
      expect(file.fileName).toBe('posts.csv');
      expect(file.type).toBe('text/csv');
      await expect(file.text()).resolves.toBe('id,title\n1,First');
    });

    test('throws a ClientError when the export fails', async () => {
      const { resource } = createResource({
        error: { detail: 'Export failed', code: 'EXPORT_FAILED', status: 500 },
        response: new Response(null, { status: 500 })
      });

      await expect(resource.export({})).rejects.toThrow(ClientError);
      await expect(resource.export({})).rejects.toThrow('Export failed');
    });
  });

  describe('uploadFiles', () => {
    test('sends a single file as multipart form data', async () => {
      const { stub, resource } = createResource();
      const image = new File(['data'], 'image.png', { type: 'image/png' });

      await resource.uploadFiles(4, { image });

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/posts/{id}/files'
      });
      expect(stub.lastCall().params.params.path).toEqual({ id: 4 });

      const formData = stub.lastCall().params.body as FormData;
      expect(formData).toBeInstanceOf(FormData);
      expect((formData.get('image') as File).name).toBe('image.png');
    });

    test('appends every file of an array field', async () => {
      const { stub, resource } = createResource();
      const files = [new File(['a'], 'a.txt'), new File(['b'], 'b.txt')];

      await resource.uploadFiles(4, { attachments: files });

      const formData = stub.lastCall().params.body as FormData;
      const uploaded = formData.getAll('attachments') as File[];
      expect(uploaded).toHaveLength(2);
      expect(uploaded.map((f) => f.name)).toEqual(['a.txt', 'b.txt']);
    });
  });

  describe('uploadFiles with replace', () => {
    test('sends the replace part before the new version of a file', async () => {
      const { stub, resource } = createResource();
      const image = new File(['v2'], 'image.png', { type: 'image/png' });
      const extra = new File(['b'], 'b.png', { type: 'image/png' });

      await resource.uploadFiles(4, {
        gallery: [{ file: image, replace: 'a-1.png' }, extra]
      });

      const formData = stub.lastCall().params.body as FormData;
      expect([...formData.keys()]).toEqual([
        'gallery:replace',
        'gallery',
        'gallery'
      ]);
      expect(formData.get('gallery:replace')).toBe('a-1.png');
      expect((formData.getAll('gallery') as File[]).map((f) => f.name)).toEqual(
        ['image.png', 'b.png']
      );
    });
  });

  describe('fileVersions', () => {
    test('gets the versions of a file by its name', async () => {
      const { stub, resource } = createResource({ data: [] });

      await resource.fileVersions(4, 'image.png', {
        params: { query: { extra: 1 } }
      });

      expect(stub.lastCall()).toMatchObject({
        method: 'get',
        path: '/api/posts/{id}/file-versions'
      });
      expect(stub.lastCall().params.params).toEqual({
        path: { id: 4 },
        query: { extra: 1, name: 'image.png' }
      });
    });
  });

  describe('deleteFileVersions', () => {
    test('posts the versions to delete', async () => {
      const { stub, resource } = createResource({ data: [] });

      await resource.deleteFileVersions(4, {
        image: { name: 'image.png', version: 'latest' }
      });

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/posts/{id}/delete-file-versions'
      });
      expect(stub.lastCall().params.params.path).toEqual({ id: 4 });
      expect(stub.lastCall().params.body).toEqual({
        image: { name: 'image.png', version: 'latest' }
      });
    });
  });

  describe('deleteFiles', () => {
    test('posts the file deletion payload', async () => {
      const { stub, resource } = createResource();

      await resource.deleteFiles(4, { image: true });

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/posts/{id}/delete-files'
      });
      expect(stub.lastCall().params.params.path).toEqual({ id: 4 });
      expect(stub.lastCall().params.body).toEqual({ image: true });
    });
  });

  describe('series', () => {
    test('writes the points of a resource, directly when asked', async () => {
      const { stub, resource } = createResource({
        data: { count: 1, queued: true }
      });

      await expect(
        resource.writeSeries(7, [{ temperature: 20 }])
      ).resolves.toEqual({
        count: 1,
        queued: true
      });
      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/posts/{id}/series'
      });
      expect(stub.lastCall().params.body).toEqual({
        points: [{ temperature: 20 }]
      });
      expect(stub.lastCall().params.params).toEqual({
        path: { id: 7 },
        query: {}
      });

      await resource.writeSeries(7, [{ temperature: 21 }], { direct: true });
      expect(stub.lastCall().params.params.query).toEqual({ ingest: 'direct' });
    });

    test('writes the points of many resources', async () => {
      const { stub, resource } = createResource({
        data: { count: 1, queued: false }
      });

      await resource.writeManySeries([{ resourceId: 1, temperature: 20 }], {
        direct: true
      });

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/posts/series'
      });
      expect(stub.lastCall().params.params.query).toEqual({ ingest: 'direct' });

      await resource.writeManySeries([{ resourceId: 1, temperature: 20 }]);
      expect(stub.lastCall().params.params.query).toEqual({});
    });

    test('queries the points of a resource, joining the fields', async () => {
      const { stub, resource } = createResource({ data: { items: [] } });

      await resource.querySeries(7, {
        fields: ['temperature', 'errors'],
        bucket: '1h',
        limit: undefined
      });

      expect(stub.lastCall()).toMatchObject({
        method: 'get',
        path: '/api/posts/{id}/series'
      });
      expect(stub.lastCall().params.params).toEqual({
        path: { id: 7 },
        query: { fields: 'temperature,errors', bucket: '1h' }
      });

      await resource.querySeries(7);
      expect(stub.lastCall().params.params.query).toEqual({});
    });

    test('queries the points of many resources', async () => {
      const { stub, resource } = createResource({ data: { items: [] } });

      await resource.queryManySeries({ ids: [1, 2], aggregate: 'max' });

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/posts/series/query'
      });
      expect(stub.lastCall().params.body).toEqual({
        ids: [1, 2],
        aggregate: 'max'
      });
    });

    test('deletes the points of a time range', async () => {
      const { stub, resource } = createResource({ data: { count: 2 } });

      await expect(
        resource.deleteSeries(7, { from: '2026-01-01' })
      ).resolves.toEqual({
        count: 2
      });
      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/posts/{id}/delete-series'
      });
      expect(stub.lastCall().params.body).toEqual({ from: '2026-01-01' });

      await resource.deleteSeries(7);
      expect(stub.lastCall().params.body).toEqual({});
    });
  });
});

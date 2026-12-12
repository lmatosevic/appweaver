import { FilesClient } from '../../../clients/modules/files-client';
import { ClientError } from '../../../errors';
import { createStubClient } from '../../fixtures/stub-client';

describe('files-client', () => {
  const fileResponse = (headers: Record<string, string>) =>
    new Response('file-content', { status: 200, headers });

  describe('public', () => {
    test('requests the file as a stream from the public path', async () => {
      const stub = createStubClient({
        response: fileResponse({ 'Content-Type': 'text/plain' })
      });
      const files = new FilesClient(stub.client, '/files');

      const file = await files.public('images/logo.png');

      expect(stub.lastCall()).toMatchObject({
        method: 'get',
        path: '/files/public/images/logo.png'
      });
      expect(stub.lastCall().params.parseAs).toBe('stream');
      await expect(file.text()).resolves.toBe('file-content');
    });

    test('falls back to the requested name when no filename header is present', async () => {
      const stub = createStubClient({
        response: fileResponse({ 'Content-Type': 'image/png' })
      });
      const files = new FilesClient(stub.client, '/files');

      const file = await files.public('logo.png');

      expect(file.fileName).toBe('logo.png');
      expect(file.type).toBe('image/png');
    });

    test('reads the file metadata from the response headers', async () => {
      const stub = createStubClient({
        response: fileResponse({
          'Content-Type': 'application/pdf',
          'Content-Length': '1024',
          'Content-Disposition': 'attachment; filename="report.pdf"',
          'Cache-Control': 'public, max-age=3600',
          'Content-Range': 'bytes 0-511/1024',
          Expires: 'Wed, 21 Oct 2026 07:28:00 GMT'
        })
      });
      const files = new FilesClient(stub.client, '/files');

      const file = await files.public('report.pdf');

      expect(file.fileName).toBe('report.pdf');
      expect(file.length).toBe(1024);
      expect(file.maxAge).toBe(3600);
      expect(file.range).toEqual({ start: 0, end: 511, total: 1024 });
      expect(file.expiresAt).toBe('Wed, 21 Oct 2026 07:28:00 GMT');
    });

    test.each([
      ['attachment; filename=report.pdf', 'report.pdf'],
      ['attachment; filename="report.pdf"; size=1024', 'report.pdf'],
      [
        'inline; FILENAME="a \\"quoted\\" name; x.txt"',
        'a "quoted" name; x.txt'
      ],
      [
        `attachment; filename="na_ve.txt"; filename*=UTF-8''na%C3%AFve%20%28v2%29.txt`,
        'naïve (v2).txt'
      ],
      [`attachment; filename*=utf-8'en'%E6%97%A5%E6%9C%AC.txt`, '日本.txt'],
      [`attachment; filename*=ISO-8859-1''caf%E9.txt`, 'café.txt'],
      [
        `attachment; filename="plain.txt"; filename*=UTF-8''%E0%A4%A`,
        'plain.txt'
      ],
      [`attachment; filename="plain.txt"; filename*=UTF-16''%00a`, 'plain.txt']
    ])('reads the file name of %s', async (header, name) => {
      const stub = createStubClient({
        response: fileResponse({ 'Content-Disposition': header })
      });
      const files = new FilesClient(stub.client, '/files');

      const file = await files.public('fallback.bin');

      expect(file.fileName).toBe(name);
    });

    test('falls back to the requested name for a header naming no file', async () => {
      const stub = createStubClient({
        response: fileResponse({ 'Content-Disposition': 'inline' })
      });
      const files = new FilesClient(stub.client, '/files');

      const file = await files.public('fallback.bin');

      expect(file.fileName).toBe('fallback.bin');
    });

    test('leaves the range undefined for a full content response', async () => {
      const stub = createStubClient({
        response: fileResponse({ 'Content-Type': 'text/plain' })
      });
      const files = new FilesClient(stub.client, '/files');

      const file = await files.public('notes.txt');

      expect(file.range).toBeUndefined();
      expect(file.maxAge).toBeUndefined();
      expect(file.length).toBe(0);
    });

    test('throws a ClientError when the file request fails', async () => {
      const stub = createStubClient({
        error: {
          detail: 'File not found',
          code: 'FILE_NOT_FOUND',
          status: 404
        },
        response: new Response(null, { status: 404 })
      });
      const files = new FilesClient(stub.client, '/files');

      await expect(files.public('missing.png')).rejects.toThrow(ClientError);
      await expect(files.public('missing.png')).rejects.toThrow(
        'File not found'
      );
      await expect(files.public('missing.png')).rejects.toMatchObject({
        route: { method: 'get', path: '/files/public/{*}' }
      });
    });

    test('falls back to the response status when the error has no code', async () => {
      const stub = createStubClient({
        error: {},
        response: new Response(null, {
          status: 500,
          statusText: 'Server Error'
        })
      });
      const files = new FilesClient(stub.client, '/files');

      await expect(files.public('boom.png')).rejects.toMatchObject({
        message: 'Server Error',
        status: 500
      });
    });
  });

  describe('protected', () => {
    test('requests the file from the protected path', async () => {
      const stub = createStubClient({
        response: fileResponse({ 'Content-Type': 'text/plain' })
      });
      const files = new FilesClient(stub.client, '/files');

      await files.protected('private/notes.txt');

      expect(stub.lastCall()).toMatchObject({
        method: 'get',
        path: '/files/protected/private/notes.txt'
      });
    });
  });

  describe('raw', () => {
    test('resolves the file as the data of a successful response', async () => {
      const response = fileResponse({ 'Content-Type': 'text/plain' });
      const stub = createStubClient({ response });
      const files = new FilesClient(stub.client, '/files');

      const {
        data,
        error,
        response: raw
      } = await files.raw.protected('docs/a.txt');

      expect(error).toBeUndefined();
      expect(raw).toBe(response);
      expect(data?.fileName).toBe('docs/a.txt');
      await expect(data?.text()).resolves.toBe('file-content');
      expect(stub.lastCall().path).toBe('/files/protected/docs/a.txt');
    });

    test('resolves the error of a failed download without throwing', async () => {
      const error = { status: 404, code: 'FILE_NOT_FOUND' };
      const stub = createStubClient({
        error,
        response: new Response(null, { status: 404 })
      });
      const files = new FilesClient(stub.client, '/files');

      const result = await files.raw.public('missing.png');

      expect(result.data).toBeUndefined();
      expect(result.error).toEqual(error);
      expect(result.response.status).toBe(404);
    });
  });
});

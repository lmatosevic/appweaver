import http from 'node:http';
import { AddressInfo } from 'node:net';

export type FakeS3Request = {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: http.IncomingHttpHeaders;
};

type StoredObject = { body: Buffer; contentType?: string };

const xml = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>${body}`;

/**
 * An in-memory server answering the S3 REST API the driver calls, addressed by path: the bucket, the objects with
 * their byte ranges, and the multipart uploads. The signatures are not checked.
 */
export class FakeS3 {
  public readonly objects = new Map<string, StoredObject>();

  public readonly requests: FakeS3Request[] = [];

  /** The status every request is answered with instead, i.e. `403`. */
  public failWith?: number;

  /** Leaves every request without an answer. */
  public hang = false;

  private readonly _uploads = new Map<string, Map<number, Buffer>>();

  private readonly _server = http.createServer((request, response) => {
    void this.handle(request, response);
  });

  constructor(public readonly bucket: string) {}

  public async start(): Promise<string> {
    await new Promise<void>((resolve) =>
      this._server.listen(0, '127.0.0.1', resolve)
    );
    const { port } = this._server.address() as AddressInfo;
    return `http://127.0.0.1:${port}`;
  }

  public async stop(): Promise<void> {
    this._server.closeAllConnections();
    await new Promise((resolve) => this._server.close(resolve));
  }

  public reset(): void {
    this.objects.clear();
    this.requests.length = 0;
    this._uploads.clear();
    this.failWith = undefined;
    this.hang = false;
  }

  private async handle(
    request: http.IncomingMessage,
    response: http.ServerResponse
  ): Promise<void> {
    const url = new URL(request.url!, 'http://localhost');
    const [bucket, ...rest] = decodeURIComponent(url.pathname)
      .slice(1)
      .split('/');
    const key = rest.join('/');
    const method = request.method!;
    const query = url.searchParams;

    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      chunks.push(chunk as Buffer);
    }
    const body = Buffer.concat(chunks);

    this.requests.push({
      method,
      path: url.pathname,
      query,
      headers: request.headers
    });

    const send = (
      status: number,
      content: string | Buffer = '',
      headers: http.OutgoingHttpHeaders = {}
    ): void => {
      response.writeHead(status, {
        'Content-Length': Buffer.byteLength(content),
        ...headers
      });
      response.end(method === 'HEAD' ? undefined : content);
    };
    const error = (status: number, code: string): void =>
      send(status, xml(`<Error><Code>${code}</Code></Error>`), {
        'Content-Type': 'application/xml'
      });

    if (this.hang) {
      return;
    }
    if (this.failWith) {
      return error(this.failWith, 'AccessDenied');
    }
    if (bucket !== this.bucket) {
      return error(404, 'NoSuchBucket');
    }
    if (!key) {
      return send(200);
    }

    const uploadId = query.get('uploadId');
    if (method === 'POST' && query.has('uploads')) {
      const id = `upload-${this._uploads.size + 1}`;
      this._uploads.set(id, new Map());
      return send(
        200,
        xml(
          `<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`
        )
      );
    }
    if (method === 'PUT' && uploadId) {
      const part = Number(query.get('partNumber'));
      this._uploads.get(uploadId)!.set(part, body);
      return send(200, '', { ETag: `"part-${part}"` });
    }
    if (method === 'POST' && uploadId) {
      const parts = [...this._uploads.get(uploadId)!.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, part]) => part);
      this._uploads.delete(uploadId);
      this.objects.set(key, { body: Buffer.concat(parts) });
      return send(
        200,
        xml(
          `<CompleteMultipartUploadResult><ETag>"complete"</ETag></CompleteMultipartUploadResult>`
        )
      );
    }

    if (method === 'PUT') {
      this.objects.set(key, {
        body,
        contentType: request.headers['content-type']
      });
      return send(200, '', { ETag: '"object"' });
    }
    if (method === 'DELETE') {
      this.objects.delete(key);
      return send(204);
    }

    const object = this.objects.get(key);
    if (!object) {
      return error(404, 'NoSuchKey');
    }

    const size = object.body.length;
    const headers = {
      'Content-Type': object.contentType ?? 'application/octet-stream',
      'Accept-Ranges': 'bytes'
    };
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
    if (!range) {
      return send(200, object.body, headers);
    }

    const start = Number(range[1]);
    const end = Math.min(range[2] ? Number(range[2]) : size - 1, size - 1);
    if (start >= size) {
      return error(416, 'InvalidRange');
    }
    return send(206, object.body.subarray(start, end + 1), {
      ...headers,
      'Content-Range': `bytes ${start}-${end}/${size}`
    });
  }
}

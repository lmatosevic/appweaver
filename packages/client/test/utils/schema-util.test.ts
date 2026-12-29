import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { OpenApiDocument } from '../../types';
import {
  normalizeNullTypes,
  parseSchemaUrl,
  readSchemaContent,
  toSchemaObject
} from '../../utils/schema-util';

describe('schema-util', () => {
  describe('parseSchemaUrl', () => {
    test('parses the supported URL protocols', () => {
      expect(parseSchemaUrl('https://example.com/openapi.json')?.protocol).toBe(
        'https:'
      );
      expect(
        parseSchemaUrl('http://localhost:3000/openapi.json')?.protocol
      ).toBe('http:');
      expect(parseSchemaUrl('file:///tmp/openapi.json')?.protocol).toBe(
        'file:'
      );
    });

    test('parses an unsupported protocol as a URL', () => {
      expect(parseSchemaUrl('ftp://example.com/openapi.json')?.protocol).toBe(
        'ftp:'
      );
    });

    test('treats a Windows drive letter path as a file path', () => {
      expect(parseSchemaUrl('C:\\projects\\api\\openapi.json')).toBeUndefined();
      expect(parseSchemaUrl('C:/projects/api/openapi.json')).toBeUndefined();
      expect(parseSchemaUrl('d:\\openapi.json')).toBeUndefined();
    });

    test('treats a relative path as a file path', () => {
      expect(parseSchemaUrl('./openapi.json')).toBeUndefined();
      expect(parseSchemaUrl('../schemas/openapi.json')).toBeUndefined();
      expect(parseSchemaUrl('openapi.json')).toBeUndefined();
    });

    test('treats a POSIX absolute path as a file path', () => {
      expect(parseSchemaUrl('/srv/api/openapi.json')).toBeUndefined();
    });
  });

  describe('readSchemaContent', () => {
    let tempDir: string;
    let schemaFile: string;
    let originalCwd: string;
    const content = '{"openapi":"3.0.3"}';

    beforeEach(() => {
      originalCwd = process.cwd();
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-schema-'));
      schemaFile = path.join(tempDir, 'openapi.json');
      fs.writeFileSync(schemaFile, content, 'utf8');
      process.chdir(tempDir);
    });

    afterEach(() => {
      process.chdir(originalCwd);
      fs.rmSync(tempDir, { recursive: true, force: true });
      jest.restoreAllMocks();
    });

    test('reads a schema from a relative file path', async () => {
      await expect(readSchemaContent('./openapi.json')).resolves.toBe(content);
    });

    test('reads a schema from a file URL', async () => {
      const fileUrl = pathToFileURL(schemaFile).toString();
      await expect(readSchemaContent(fileUrl)).resolves.toBe(content);
    });

    test('reads a schema from an absolute file path', async () => {
      await expect(readSchemaContent(schemaFile)).resolves.toBe(content);
    });

    test('rejects when the local file does not exist', async () => {
      await expect(readSchemaContent('./missing.json')).rejects.toThrow();
    });

    test('fetches a schema over http', async () => {
      const fetchMock = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response(content, { status: 200 }));

      await expect(
        readSchemaContent('https://example.com/openapi.json')
      ).resolves.toBe(content);
      expect(fetchMock).toHaveBeenCalledWith(
        'https://example.com/openapi.json'
      );
    });

    test('rejects when the schema URL is not reachable', async () => {
      jest
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(new Error('connection refused'));

      await expect(
        readSchemaContent('http://localhost:1/openapi.json')
      ).rejects.toThrow('Cannot access schema URL');
    });

    test('rejects when the response status is not ok', async () => {
      jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(
          new Response('missing', { status: 404, statusText: 'Not Found' })
        );

      await expect(
        readSchemaContent('https://example.com/openapi.json')
      ).rejects.toThrow('Not Found');
    });
  });

  describe('toSchemaObject', () => {
    test('parses a JSON schema', async () => {
      const schema = await toSchemaObject(
        '{"openapi":"3.0.3","info":{"title":"API","version":"1.0.0"}}'
      );
      expect(schema.openapi).toBe('3.0.3');
      expect(schema.info.title).toBe('API');
    });

    test('parses a YAML schema', async () => {
      const schema = await toSchemaObject(
        ['openapi: 3.0.3', 'info:', '  title: API', '  version: 1.0.0'].join(
          '\n'
        )
      );
      expect(schema.openapi).toBe('3.0.3');
      expect(schema.info.title).toBe('API');
    });

    test('throws for content that is neither JSON nor YAML', async () => {
      await expect(toSchemaObject('{ this: is: not: valid }')).rejects.toThrow(
        'Unable to parse schema object in JSON or YAML format.'
      );
    });

    test('reads the scalars of a YAML schema by the core schema of YAML 1.2', async () => {
      const schema = await toSchemaObject(
        [
          '%YAML 1.1',
          '---',
          'openapi: 3.1.0',
          'info: { title: yes, version: 1.0 }',
          'x-date: 2020-01-01',
          'x-octal: 010',
          'x-base: &base { type: string }',
          'x-merged: { <<: *base }',
          'x-same: *base',
          '200: ok'
        ].join('\n')
      );

      expect(schema).toEqual({
        openapi: '3.1.0',
        info: { title: 'yes', version: 1 },
        'x-date': '2020-01-01',
        'x-octal': 10,
        'x-base': { type: 'string' },
        'x-merged': { '<<': { type: 'string' } },
        'x-same': { type: 'string' },
        '200': 'ok'
      });
    });

    test.each([
      ['an empty document', ''],
      ['a document of comments', '# nothing'],
      ['several documents', 'a: 1\n---\nb: 2'],
      ['a key given twice', 'a: 1\na: 2'],
      ['a tag outside the core schema', 'a: !!binary aGVsbG8='],
      ['an unknown tag', 'a: !custom value']
    ])('throws for %s', async (_name, content) => {
      await expect(toSchemaObject(content)).rejects.toThrow(
        'Unable to parse schema object in JSON or YAML format.'
      );
    });
  });

  describe('normalizeNullTypes', () => {
    const document = (schemas: Record<string, unknown>): OpenApiDocument => ({
      openapi: '3.0.3',
      info: { title: 'API', version: '1.0.0' },
      paths: {},
      components: { schemas: schemas as any }
    });

    test('rewrites the OpenAPI 3.0 null schemas into the null type', () => {
      const schema = document({
        Value: {
          anyOf: [
            { type: 'string' },
            { type: 'object', nullable: true, enum: [null] },
            { nullable: true, enum: [null] }
          ]
        }
      });

      normalizeNullTypes(schema);

      expect(schema.components?.schemas?.['Value']).toEqual({
        anyOf: [{ type: 'string' }, { type: 'null' }, { type: 'null' }]
      });
    });

    test('keeps the other nullable schemas unchanged', () => {
      const schemas = {
        Status: { type: 'string', nullable: true, enum: ['Draft', null] },
        Content: { type: 'string', nullable: true },
        Meta: { type: 'object', nullable: true, enum: ['a'] }
      };
      const schema = document(structuredClone(schemas));

      normalizeNullTypes(schema);

      expect(schema.components?.schemas).toEqual(schemas);
    });
  });
});

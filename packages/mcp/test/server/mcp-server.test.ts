import { Type } from 'typebox';
import { Format } from 'typebox/format';
import {
  AiError,
  configOverrides,
  createLogger,
  ErrorCode,
  Memory
} from '@appweaver/common';
import { define } from '@appweaver/core';
import { InMemory } from '@appweaver/core/drivers';
import {
  recordTelemetry,
  resetContext,
  TelemetryRecorder
} from '@appweaver/testing';
import {
  availableTools,
  handleMcpMessage,
  MCP_META_PROTOCOL_VERSION,
  MCP_PROTOCOL_VERSIONS
} from '../../server/mcp-server';
import { createMcpTool } from '../../tools/create-tool';
import { admin, user, usePosts } from '../fixtures/mcp-app';

const logger = createLogger('mcp');

/** Sends a request, returning its result or its error. */
const send = (method: string, params?: object, as: object | null = user) =>
  handleMcpMessage({ jsonrpc: '2.0', id: 7, method, params }, as as never);

const call = async (name: string, args: object = {}, as: object = user) =>
  ((await send('tools/call', { name, arguments: args }, as)) as any).result;

describe('mcp-server', () => {
  beforeEach(() => {
    resetContext();
    jest.spyOn(logger, 'info').mockImplementation();
    jest.spyOn(logger, 'warn').mockImplementation();
    jest.spyOn(logger, 'error').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const key of Object.keys(configOverrides)) {
      delete configOverrides[key];
    }
  });

  afterAll(() => {
    resetContext();
  });

  describe('handleMcpMessage', () => {
    test('rejects an invalid request, a batch and an unknown method', async () => {
      await expect(handleMcpMessage({ id: 1 }, null)).resolves.toMatchObject({
        id: 1,
        error: { code: -32600 }
      });
      await expect(handleMcpMessage([], null)).resolves.toMatchObject({
        id: null,
        error: { code: -32600 }
      });
      await expect(handleMcpMessage(null, null)).resolves.toMatchObject({
        error: { code: -32600 }
      });
      await expect(send('resources/list')).resolves.toEqual({
        jsonrpc: '2.0',
        id: 7,
        error: { code: -32601, message: 'Method not found: resources/list' }
      });
    });

    test('rejects an ID that is not a string, a number or null', async () => {
      await expect(
        handleMcpMessage(
          { jsonrpc: '2.0', id: { session: 1 }, method: 'ping' },
          null
        )
      ).resolves.toEqual({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid JSON-RPC request' }
      });
      await expect(
        handleMcpMessage({ jsonrpc: '2.0', id: null, method: 'ping' }, null)
      ).resolves.toEqual({ jsonrpc: '2.0', id: null, result: {} });
    });

    test('serves a request of the protocol version of its _meta without initialize', async () => {
      const meta = (version: string) => ({
        _meta: { [MCP_META_PROTOCOL_VERSION]: version }
      });

      await expect(send('ping', meta('2026-07-28'))).resolves.toEqual({
        jsonrpc: '2.0',
        id: 7,
        result: {}
      });
      await expect(send('tools/list', meta('2000-01-01'))).resolves.toEqual({
        jsonrpc: '2.0',
        id: 7,
        error: {
          code: -32602,
          message: 'Unsupported protocol version: "2000-01-01"',
          data: { supported: MCP_PROTOCOL_VERSIONS, requested: '2000-01-01' }
        }
      });
    });

    test('answers no notification', async () => {
      await expect(
        handleMcpMessage({ jsonrpc: '2.0', method: 'ping' }, null)
      ).resolves.toBeUndefined();
    });

    test('describes the tools with their schemas and annotations', async () => {
      createMcpTool({
        name: 'lookup',
        title: 'Look up',
        description: 'Looks a word up',
        input: Type.Object({ word: Type.String() }),
        output: Type.Object({ meaning: Type.String() }),
        readOnly: true,
        handler: () => ({ meaning: 'x' })
      });

      const { result } = (await send('tools/list')) as any;

      expect(result.tools).toEqual([
        {
          name: 'lookup',
          title: 'Look up',
          description: 'Looks a word up',
          inputSchema: {
            type: 'object',
            properties: { word: { type: 'string' } },
            required: ['word'],
            additionalProperties: false
          },
          outputSchema: {
            type: 'object',
            properties: { meaning: { type: 'string' } },
            required: ['meaning']
          },
          annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            openWorldHint: false
          }
        }
      ]);
    });

    test('rejects an unknown tool, or one the user may not call', async () => {
      createMcpTool({ name: 'admin', roles: ['admin'], handler: () => 1 });

      await expect(
        send('tools/call', { name: 'admin', arguments: {} })
      ).resolves.toMatchObject({ error: { code: -32602 } });
      await expect(call('admin', {}, admin)).resolves.toMatchObject({
        structuredContent: { result: 1 }
      });
    });

    test('rejects a tool name that is not a string', async () => {
      await expect(
        send('tools/call', { name: { toString: 1 }, arguments: {} })
      ).resolves.toMatchObject({
        error: { code: -32602, message: 'The tool name must be a string' }
      });
    });

    test('answers a call past the rate limit of the user with its error', async () => {
      define(new InMemory(), Memory);
      configOverrides.MCP_RATE_LIMIT_ENABLED = true;
      configOverrides.MCP_RATE_LIMIT_MAX = 1;
      createMcpTool({ name: 'limited', handler: () => 1 });

      await expect(call('limited')).resolves.not.toHaveProperty('isError');
      const limited = await call('limited');

      expect(limited.isError).toBe(true);
      expect(JSON.parse(limited.content[0].text)).toMatchObject({
        code: ErrorCode.McpRateLimited,
        details: { limit: 1 }
      });
    });

    test('returns a text, an object and any other value', async () => {
      createMcpTool({ name: 'text', handler: () => 'plain' });
      createMcpTool({ name: 'object', handler: () => ({ a: 1 }) });
      createMcpTool({ name: 'list', handler: () => [1, 2] });
      createMcpTool({ name: 'nothing', handler: () => undefined });

      await expect(call('text')).resolves.toEqual({
        content: [{ type: 'text', text: 'plain' }]
      });
      await expect(call('object')).resolves.toEqual({
        content: [{ type: 'text', text: '{"a":1}' }],
        structuredContent: { a: 1 }
      });
      await expect(call('list')).resolves.toEqual({
        content: [{ type: 'text', text: '[1,2]' }],
        structuredContent: { result: [1, 2] }
      });
      await expect(call('nothing')).resolves.toEqual({
        content: [{ type: 'text', text: 'null' }],
        structuredContent: { result: null }
      });
    });

    test('validates the arguments, filling in their defaults', async () => {
      const handler = jest.fn(() => 'ok');
      createMcpTool({
        name: 'count',
        input: Type.Object({
          n: Type.Integer(),
          step: Type.Integer({ default: 1 })
        }),
        handler
      });

      const invalid = await call('count', { n: 'many' });
      await call('count', { n: '3' });

      expect(invalid.isError).toBe(true);
      expect(JSON.parse(invalid.content[0].text)).toMatchObject({
        code: ErrorCode.McpInputInvalid,
        details: { tool: 'count', errors: [expect.stringContaining('/n')] }
      });
      expect(handler).toHaveBeenCalledWith(
        { n: 3, step: 1 },
        expect.objectContaining({ user })
      );
    });

    test('rejects the arguments the schema does not declare', async () => {
      const handler = jest.fn(() => 'ok');
      createMcpTool({
        name: 'search',
        input: Type.Object({
          filter: Type.Optional(Type.Object({ title: Type.String() })),
          tags: Type.Optional(Type.Record(Type.String(), Type.String())),
          meta: Type.Optional(Type.Object({}, { additionalProperties: true }))
        }),
        handler
      });

      const extra = await call('search', {
        filter: { title: 'a', secret: 'b' },
        role: 'admin'
      });
      await call('search', { tags: { any: 'x' }, meta: { open: 1 } });

      expect(extra.isError).toBe(true);
      expect(JSON.parse(extra.content[0].text).details.errors).toEqual([
        '/role: unknown property',
        '/filter/secret: unknown property'
      ]);
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith(
        { tags: { any: 'x' }, meta: { open: 1 } },
        expect.anything()
      );
    });

    test('refuses a filter, a sort or a field of a resource tool its schema leaves out', async () => {
      const service = usePosts({
        actions: ['query', 'create'],
        exclude: ['views']
      });

      const results = await Promise.all([
        call('post_query', { filter: { secret: { _starts: 'h' } } }),
        call('post_query', { filter: { views: { _gt: 1 } } }),
        call('post_query', { sort: { secret: 'asc' } }),
        call('post_query', { filter: { createdBy: { email: 'a' } } }),
        call('post_create', {
          title: 'a',
          tags: [],
          meta: {},
          secret: 'injected'
        })
      ]);

      expect(results.map((r) => JSON.parse(r.content[0].text))).toEqual(
        [
          '/filter/secret',
          '/filter/views',
          '/sort/secret',
          '/filter/createdBy',
          '/secret'
        ].map((path) =>
          expect.objectContaining({
            code: ErrorCode.McpInputInvalid,
            details: expect.objectContaining({
              errors: [`${path}: unknown property`]
            })
          })
        )
      );
      expect(service.query).not.toHaveBeenCalled();
      expect(service.create).not.toHaveBeenCalled();
    });

    test('refuses an excluded field written by a resource tool', async () => {
      configOverrides.MCP_DESTRUCTIVE_ENABLED = true;
      const service = usePosts({
        actions: ['create', 'update'],
        exclude: ['views', 'status']
      });

      const results = await Promise.all([
        call('post_create', { title: 'a', views: 1, tags: [], meta: {} }),
        call('post_update', { id: 1, data: { status: 'published' } })
      ]);
      await call('post_create', { title: 'a', tags: [], meta: {} });
      await call('post_update', { id: 1, data: { title: 'b' } });

      expect(results.map((r) => JSON.parse(r.content[0].text))).toEqual(
        ['/views', '/data/status'].map((path) =>
          expect.objectContaining({
            code: ErrorCode.McpInputInvalid,
            details: expect.objectContaining({
              errors: [`${path}: unknown property`]
            })
          })
        )
      );
      expect(service.create.mock.calls).toEqual([
        [{ title: 'a', tags: [], meta: {} }]
      ]);
      expect(service.update.mock.calls).toEqual([[1, { title: 'b' }]]);
    });

    test('refuses the range of an aggregation without a visible date field', async () => {
      const service = usePosts({
        actions: ['aggregate'],
        exclude: ['createdAt', 'updatedAt']
      });

      const ranged = await call('post_aggregate', {
        select: { views: { sum: true } },
        interval: '1d'
      });
      await call('post_aggregate', { select: { views: { sum: true } } });

      expect(JSON.parse(ranged.content[0].text)).toMatchObject({
        code: ErrorCode.McpInputInvalid,
        details: { errors: ['/interval: unknown property'] }
      });
      expect(service.aggregate.mock.calls).toEqual([
        [{ select: { views: { sum: true } } }]
      ]);
    });

    test('rejects a null or an empty argument instead of converting it', async () => {
      const handler = jest.fn(() => 'ok');
      createMcpTool({
        name: 'search',
        input: Type.Object({
          text: Type.Optional(Type.String()),
          size: Type.Optional(Type.Integer())
        }),
        handler
      });

      const nullText = await call('search', { text: null });
      const emptySize = await call('search', { size: '' });

      expect(nullText.isError).toBe(true);
      expect(emptySize.isError).toBe(true);
      expect(handler).not.toHaveBeenCalled();
    });

    test('checks the string formats of the arguments', async () => {
      // No format is registered until a validation needs them
      Format.Reset();
      const handler = jest.fn(() => 'ok');
      createMcpTool({
        name: 'schedule',
        input: Type.Object({
          at: Type.String({ format: 'date-time' }),
          email: Type.String({ format: 'email' })
        }),
        handler
      });

      const valid = await call('schedule', {
        at: '2026-11-19T14:37:00.000Z',
        email: 'ana@example.com'
      });
      const invalid = await call('schedule', {
        at: 'tomorrow',
        email: 'ana@example.com'
      });

      expect(valid.isError).toBeFalsy();
      expect(handler).toHaveBeenCalledTimes(1);
      expect(JSON.parse(invalid.content[0].text).details.errors).toEqual([
        expect.stringContaining('/at: must match format "date-time"')
      ]);
    });

    test('returns the error of a failed call, hiding an unexpected one', async () => {
      createMcpTool({
        name: 'known',
        handler: () => {
          throw new AiError(ErrorCode.AiTimeout, 'Too slow', {
            model: 'm',
            endpoint: 'e'
          });
        }
      });
      createMcpTool({
        name: 'unknown',
        handler: () => {
          throw new Error('Database password is wrong');
        }
      });

      const known = await call('known');
      const unknown = await call('unknown');

      expect(known.isError).toBe(true);
      expect(JSON.parse(known.content[0].text)).toEqual({
        code: ErrorCode.AiTimeout,
        message: 'Too slow',
        details: { model: 'm', endpoint: 'e' }
      });
      expect(JSON.parse(unknown.content[0].text)).toEqual({
        code: ErrorCode.InternalError,
        message: 'The tool failed'
      });
      expect(logger.error).toHaveBeenCalled();
    });

    test('refuses a result over the size limit', async () => {
      configOverrides.MCP_MAX_RESULT_SIZE = '10B';
      createMcpTool({ name: 'big', handler: () => 'x'.repeat(20) });

      const result = await call('big');

      expect(JSON.parse(result.content[0].text)).toMatchObject({
        code: ErrorCode.McpResultTooLarge,
        details: { size: 20, limit: 10 }
      });
    });

    test('logs the calls unless disabled', async () => {
      createMcpTool({ name: 'quiet', handler: () => 'ok' });

      await call('quiet');
      configOverrides.MCP_LOG_CALLS = false;
      await call('quiet');

      expect(logger.info).toHaveBeenCalledTimes(1);
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ tool: 'quiet', userId: 1, isError: false }),
        'MCP tool called'
      );
    });
  });

  describe('availableTools', () => {
    test('hides the destructive tools until they are enabled', () => {
      usePosts({ actions: ['find', 'create', 'update', 'delete'] });
      createMcpTool({ name: 'wipe', destructive: true, handler: () => 0 });
      const names = () => availableTools(user as never).map((t) => t.name);

      const hidden = names();
      configOverrides.MCP_DESTRUCTIVE_ENABLED = true;

      expect(hidden).toEqual(['post_find', 'post_create']);
      expect(names()).toEqual([
        'wipe',
        'post_find',
        'post_create',
        'post_update',
        'post_delete'
      ]);
      expect(logger.warn).toHaveBeenCalledWith(
        { tool: 'wipe' },
        expect.stringContaining('mcp.destructiveEnabled')
      );
    });

    test('keeps the first tool of a name', () => {
      usePosts({ actions: ['find'] });
      createMcpTool({ name: 'post_find', handler: () => 'custom' });

      const tools = availableTools(user);

      expect(tools).toHaveLength(1);
      expect(tools[0].call({}, { user: null })).toBe('custom');
    });
  });

  describe('telemetry', () => {
    let telemetry: TelemetryRecorder;

    beforeEach(() => {
      telemetry = recordTelemetry();
    });

    afterEach(async () => {
      await telemetry.stop();
    });

    test('traces the tool calls and measures them', async () => {
      createMcpTool({ name: 'traced', handler: () => 'ok' });
      createMcpTool({
        name: 'failing',
        handler: () => {
          throw new Error('boom');
        }
      });

      await call('traced');
      await call('failing');

      expect(telemetry.span('tools/call traced').attributes).toMatchObject({
        'mcp.method.name': 'tools/call',
        'gen_ai.tool.name': 'traced'
      });
      expect(
        telemetry.span('tools/call failing').attributes['error.type']
      ).toBe('Error');
      expect(
        await telemetry.metric('mcp.server.operation.duration')
      ).toBeDefined();
    });

    test('records nothing while the instrumentation is off', async () => {
      configOverrides.TELEMETRY_INSTRUMENTATIONS_MCP = false;
      createMcpTool({ name: 'untraced', handler: () => 'ok' });

      await call('untraced');

      expect(telemetry.spans()).toEqual([]);
    });
  });
});

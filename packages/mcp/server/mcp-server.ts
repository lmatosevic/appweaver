import { TSchema } from 'typebox';
import { Value } from 'typebox/value';
import {
  appConfig,
  AuthUser,
  convertValue,
  createLogger,
  ErrorCode,
  isAppweaverError,
  McpError,
  RealtimeAccess,
  registerSchemaFormats
} from '@appweaver/common';
import { setRequestScope } from '@appweaver/core';
import { hasPermissions, hasRoles } from '@appweaver/data';
import { mcpConfig } from '../config';
import { mcpTools } from '../tools/create-tool';
import { resourceTools } from '../tools/resource-tools';
import { McpTool } from '../types';
import { closeSchema, toJsonSchema } from '../utils/schema-util';
import { traceToolCall } from '../utils/telemetry';
import { checkRateLimit } from './rate-limit';
import { cachedToolCall } from './tool-cache';

const logger = createLogger('mcp');

/** The protocol versions the server speaks, the latest first. */
export const MCP_PROTOCOL_VERSIONS = [
  '2026-07-28',
  '2025-11-25',
  '2025-06-18',
  '2025-03-26'
];

/** The `_meta` key of the protocol version a request of a stateless client carries, without `initialize`. */
export const MCP_META_PROTOCOL_VERSION =
  'io.modelcontextprotocol/protocolVersion';

/** A JSON-RPC message of a client. */
type JsonRpcMessage = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, any>;
};

/** A JSON-RPC response of the server. */
export type JsonRpcResponse = {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
};

/** The result of a tool call. */
export type McpToolResult = {
  content: { type: 'text'; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

/** The warnings already logged, each logged once. */
const logged = new Set<string>();

/** The description of each tool, built once. */
const descriptions = new WeakMap<McpTool, object>();

/**
 * Handles a JSON-RPC message of an MCP client as the user of the request: `initialize`, `ping`, `tools/list` and
 * `tools/call`. A notification gets no response. The server keeps no session, so a request may carry its protocol
 * version in its `_meta` (`io.modelcontextprotocol/protocolVersion`, the stateless clients of 2026-07-28) or the
 * `MCP-Protocol-Version` header instead of an `initialize`, an unsupported one refused with the supported versions.
 *
 * @param {unknown} message - The message.
 * @param {AuthUser | null} user - The user of the request, null when anonymous.
 * @param {AbortSignal} [signal] - Aborted when the request ends.
 * @param {string} [protocolVersion] - The protocol version of the `MCP-Protocol-Version` header.
 * @return {Promise<JsonRpcResponse | undefined>} The response, undefined for a notification.
 */
export async function handleMcpMessage(
  message: unknown,
  user: AuthUser | null,
  signal?: AbortSignal,
  protocolVersion?: string
): Promise<JsonRpcResponse | undefined> {
  const request = (message ?? {}) as JsonRpcMessage;
  const validId = request.id === undefined || isJsonRpcId(request.id);
  const id = validId ? (request.id ?? null) : null;
  if (
    Array.isArray(message) ||
    request.jsonrpc !== '2.0' ||
    typeof request.method !== 'string' ||
    !validId
  ) {
    return error(id, INVALID_REQUEST, 'Invalid JSON-RPC request');
  }
  if (request.id === undefined) {
    return undefined;
  }
  const version = request.params?._meta?.[MCP_META_PROTOCOL_VERSION] as unknown;
  for (const requested of [version, protocolVersion]) {
    if (requested !== undefined && !isSupportedVersion(requested)) {
      return error(
        id,
        INVALID_PARAMS,
        `Unsupported protocol version: ${JSON.stringify(requested)}`,
        { supported: MCP_PROTOCOL_VERSIONS, requested }
      );
    }
  }

  switch (request.method) {
    case 'initialize':
      return result(id, initialize(request.params?.protocolVersion));
    case 'ping':
      return result(id, {});
    case 'tools/list':
      return result(id, {
        tools: availableTools(user).map(describeTool)
      });
    case 'tools/call': {
      const name: unknown = request.params?.name;
      const tool = availableTools(user).find((entry) => entry.name === name);
      if (!tool) {
        return error(
          id,
          INVALID_PARAMS,
          typeof name === 'string'
            ? `Unknown tool: ${name}`
            : 'The tool name must be a string'
        );
      }
      // The audit log entry of the request, and the changes the tool makes, name the tool
      setRequestScope({ source: 'mcp', action: `mcp.${tool.name}` });
      return result(
        id,
        await callTool(tool, request.params?.arguments ?? {}, user, signal)
      );
    }
    default:
      return error(id, METHOD_NOT_FOUND, `Method not found: ${request.method}`);
  }
}

/**
 * Lists the tools a user may call: the custom tools and the resource actions their access allows, the destructive
 * ones only with `mcp.destructiveEnabled`.
 *
 * @param {AuthUser | null} user - The user, null when anonymous.
 * @return {McpTool[]} The tools.
 */
export function availableTools(user: AuthUser | null): McpTool[] {
  const tools = new Map<string, McpTool>();
  for (const tool of [...mcpTools(), ...resourceTools()]) {
    if (tools.has(tool.name)) {
      logOnce(`duplicate:${tool.name}`, () =>
        logger.warn({ tool: tool.name }, 'MCP tool name already taken')
      );
      continue;
    }
    if (tool.destructive && !mcpConfig.DESTRUCTIVE_ENABLED) {
      logOnce(tool.name, () =>
        logger.warn(
          { tool: tool.name },
          'Destructive MCP tool hidden, enable it with mcp.destructiveEnabled'
        )
      );
      continue;
    }
    if (hasAccess(user, tool.access)) {
      tools.set(tool.name, tool);
    }
  }
  return [...tools.values()];
}

/**
 * Whether the server speaks a protocol version.
 *
 * @param {unknown} version - The version a client asked for.
 * @return {boolean} True when supported.
 */
export function isSupportedVersion(version: unknown): boolean {
  return MCP_PROTOCOL_VERSIONS.includes(version as string);
}

function initialize(requested: unknown) {
  const protocolVersion = MCP_PROTOCOL_VERSIONS.includes(requested as string)
    ? (requested as string)
    : MCP_PROTOCOL_VERSIONS[0];
  return {
    protocolVersion,
    capabilities: { tools: { listChanged: false } },
    serverInfo: {
      name: mcpConfig.SERVER_NAME ?? appConfig.NAME,
      version: appConfig.VERSION
    },
    ...(mcpConfig.INSTRUCTIONS ? { instructions: mcpConfig.INSTRUCTIONS } : {})
  };
}

function describeTool(tool: McpTool): object {
  const cached = descriptions.get(tool);
  if (cached) {
    return cached;
  }
  const description = {
    name: tool.name,
    ...(tool.title ? { title: tool.title } : {}),
    description: tool.description,
    inputSchema: toJsonSchema(closeSchema(tool.input)),
    ...(tool.output ? { outputSchema: toJsonSchema(tool.output) } : {}),
    annotations: {
      readOnlyHint: tool.readOnly,
      destructiveHint: tool.destructive,
      openWorldHint: false
    }
  };
  descriptions.set(tool, description);
  return description;
}

async function callTool(
  tool: McpTool,
  input: unknown,
  user: AuthUser | null,
  signal?: AbortSignal
): Promise<McpToolResult> {
  const started = performance.now();
  let outcome: McpToolResult;
  let cached = false;
  try {
    await checkRateLimit(user);
    // TypeBox fails every format it has not registered, i.e. a date-time
    registerSchemaFormats();
    const args = convertValue(
      tool.input,
      Value.Default(tool.input, structuredClone(input))
    );
    const errors = inputErrors(tool.input, args);
    if (errors.length) {
      throw new McpError(
        ErrorCode.McpInputInvalid,
        `Invalid arguments of the tool '${tool.name}'`,
        { tool: tool.name, errors }
      );
    }
    ({ result: outcome, cached } = await cachedToolCall(
      tool,
      args,
      user,
      async () =>
        toResult(
          tool,
          await traceToolCall(tool.name, () =>
            tool.call(args, { user, signal })
          )
        )
    ));
  } catch (e) {
    outcome = errorResult(tool, e);
  }
  if (mcpConfig.LOG_CALLS) {
    logger.info(
      {
        tool: tool.name,
        userId: user?.id ?? null,
        durationMs: Math.round(performance.now() - started),
        isError: outcome.isError ?? false,
        ...(cached ? { cached } : {})
      },
      'MCP tool called'
    );
  }
  return outcome;
}

/** The result of a value a tool returned: a text, or a JSON value also given as structured content. */
function toResult(tool: McpTool, value: unknown): McpToolResult {
  const text =
    typeof value === 'string' ? value : (JSON.stringify(value) ?? 'null');
  const limit = mcpConfig.MAX_RESULT_SIZE;
  const size = Buffer.byteLength(text);
  if (size > limit) {
    throw new McpError(
      ErrorCode.McpResultTooLarge,
      `The result of the tool '${tool.name}' is too large (${size} bytes, at most ${limit}), ask for less`,
      { tool: tool.name, size, limit }
    );
  }
  const structured =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (JSON.parse(text) as Record<string, unknown>)
      : typeof value === 'string'
        ? undefined
        : { result: JSON.parse(text) };
  return {
    content: [{ type: 'text', text }],
    ...(structured ? { structuredContent: structured } : {})
  };
}

/** The result of a failed call: the code, the message and the details of an Appweaver error, any other one hidden. */
function errorResult(tool: McpTool, e: unknown): McpToolResult {
  if (!isAppweaverError(e)) {
    logger.error({ err: e, tool: tool.name }, 'MCP tool failed');
  }
  const body = isAppweaverError(e)
    ? { code: e.code, message: e.message, details: e.details }
    : { code: ErrorCode.InternalError, message: 'The tool failed' };
  return {
    content: [{ type: 'text', text: JSON.stringify(body) }],
    isError: true
  };
}

/** The errors of the arguments of a tool, a property its schema does not declare refused like in the API. */
function inputErrors(input: TSchema, args: unknown): string[] {
  const errors: string[] = [];
  for (const item of Value.Errors(closeSchema(input), args)) {
    if (item.keyword === 'additionalProperties') {
      // Reported per property by its false schema
      continue;
    }
    const path = item.instancePath || '/';
    errors.push(
      item.keyword === 'boolean' &&
        item.schemaPath.endsWith('/additionalProperties')
        ? `${path}: unknown property`
        : `${path}: ${item.message}`
    );
  }
  return errors;
}

/** Whether the ID of a request is one JSON-RPC allows: a string, a number or null. */
function isJsonRpcId(id: unknown): boolean {
  return id === null || typeof id === 'string' || typeof id === 'number';
}

function hasAccess(user: AuthUser | null, access: RealtimeAccess): boolean {
  if (access.public) {
    return true;
  }
  return (
    !!user &&
    hasRoles(user, access.roles) &&
    hasPermissions(user, access.permissions)
  );
}

function logOnce(key: string, log: () => void): void {
  if (!logged.has(key)) {
    logged.add(key);
    log();
  }
}

function result(id: string | number | null, value: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, result: value };
}

function error(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown
): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    error: { code, message, ...(data === undefined ? {} : { data }) }
  };
}

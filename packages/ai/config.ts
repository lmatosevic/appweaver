import { Type } from 'typebox';
import { defineConfig, Duration } from '@appweaver/common';

/** An endpoint of the `ai.endpoints` config: a server speaking the API of a driver. */
export const aiEndpointSchema = Type.Object({
  /** The preset of the driver, the base URL, the API key variable and the capabilities, i.e. `ollama`. */
  preset: Type.Optional(Type.String()),
  /** The driver talking to the endpoint. Default: the driver of the preset, otherwise `openai`. */
  driver: Type.Optional(Type.String()),
  /** The base URL of the API, i.e. `http://localhost:11434/v1`. Default: the one of the preset. */
  baseUrl: Type.Optional(Type.String()),
  /** The API key. Default: the environment variable of the preset, i.e. `OPENROUTER_API_KEY`. */
  apiKey: Type.Optional(Type.String({ secret: true })),
  /** Headers sent with every request, as `Name: value` strings, secret as they usually carry a credential. */
  headers: Type.Optional(Type.Array(Type.String(), { secret: true })),
  /** The capabilities of its models (`tools`, `json`, `json-schema`, `images`, `files`, `reasoning`, `embeddings`).
   * Default: the ones of the preset. */
  capabilities: Type.Optional(Type.Array(Type.String())),
  /** The timeout of a request, milliseconds or a duration string. Default: `ai.timeout`. */
  timeout: Type.Optional(Duration()),
  /** The retries of a failed request. Default: `ai.maxRetries`. */
  maxRetries: Type.Optional(Type.Integer())
});

export const aiConfig = defineConfig('ai', {
  /** The endpoints by name, the prefix of the model references (`local:qwen3:8b`), i.e.
   * `{ "local": { "preset": "ollama" } }`, each property also a variable (`AI_ENDPOINTS_LOCAL_BASE_URL`). The `mock`
   * endpoint is built in. Default: `{}`. */
  ENDPOINTS: Type.Record(Type.String(), aiEndpointSchema, { default: {} }),
  /** The model of a call naming none, a model reference (`<endpoint>:<model>`) or an alias, i.e. `local:qwen3:8b`. */
  DEFAULT_MODEL: Type.Optional(Type.String()),
  /** The embedding model of a call naming none, a model reference or an alias, i.e. `local:nomic-embed-text`. */
  DEFAULT_EMBEDDING_MODEL: Type.Optional(Type.String()),
  /** Names the code calls the models by, i.e. `{ "fast": "local:qwen3:8b" }`, each a model reference or a list of
   * them tried in turn on a retriable error (comma-separated in a variable). Default: `{}`. */
  ALIASES: Type.Record(
    Type.String(),
    Type.Union([Type.String(), Type.Array(Type.String())]),
    { default: {} }
  ),
  /** The maximum output tokens of a call setting none. Default: the one of the model. */
  MAX_TOKENS: Type.Optional(Type.Integer()),
  /** The temperature of a call setting none. Default: the one of the model. */
  TEMPERATURE: Type.Optional(Type.Number()),
  /** The timeout of a request to a model, milliseconds or a duration string. Default: `120000`. */
  TIMEOUT: Duration({ default: 120000 }),
  /** The retries of a request failing with a rate limit, a timeout or a server error. Default: `2`. */
  MAX_RETRIES: Type.Integer({ default: 2 }),
  /** The maximum model calls of a call running tools. Default: `5`. */
  MAX_STEPS: Type.Integer({ default: 5 }),
  /** The calls repairing an object not matching its schema. Default: `1`. */
  REPAIR_ATTEMPTS: Type.Integer({ default: 1 }),
  /** Log the prompts and the responses at the debug level. Default: `false`. */
  LOG_PROMPTS: Type.Boolean({ default: false }),
  /** The endpoints the health check of the AI service checks, by listing their models. Default: `[]`. */
  HEALTH_CHECK_ENDPOINTS: Type.Array(Type.String(), { default: [] }),
  /** The jobs of the `ai` queue a worker runs at once. Default: `4`. */
  QUEUE_CONCURRENCY: Type.Integer({ default: 4 }),
  /** How long a queued call is waited for, its time in the queue included, milliseconds or a duration string. A queued
   * stream is given up only after that long without a part. Default: `'10m'`. */
  QUEUE_TIMEOUT: Duration({ default: '10m', minimum: 1 }),
  /** How long the parts of a queued stream are batched for before they are published, milliseconds or a duration
   * string. Default: `50`. */
  STREAM_FLUSH_INTERVAL: Duration({ default: 50, minimum: 1 })
});

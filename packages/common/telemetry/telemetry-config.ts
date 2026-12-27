import { Type } from 'typebox';
import { defineConfig } from '../config/define-config';

/** What the trace context sent by a client does to the trace of its request or realtime action. */
export enum ClientTraceContext {
  /** The trace of the client is continued, with its sampling decision and its baggage. */
  Continue = 'continue',
  /** A new trace is started, linked to the span of the client. */
  Link = 'link',
  /** The trace context of the client is not read. */
  Ignore = 'ignore'
}

export const telemetryConfig = defineConfig('telemetry', {
  /** Enable the OpenTelemetry instrumentation of the framework. The spans and metrics are recorded once an
   * OpenTelemetry SDK is registered, i.e. by the `@appweaver/opentelemetry` module. Default: `true`. */
  ENABLED: Type.Boolean({ default: true }),
  /** Add the `trace_id`, `span_id` and `trace_flags` of the active span to every log record. Default: `true`. */
  LOG_CORRELATION: Type.Boolean({ default: true }),
  /** What the trace context sent by a client does, the `traceparent` header of a request or the `traceparent` of a
   * realtime action: `continue` its trace, with its sampling decision and its baggage, `link` a new trace to it, or
   * `ignore` it. Set `link` or `ignore` on an API open to clients that are not trusted. Default: `'continue'`. */
  CLIENT_TRACE_CONTEXT: Type.Enum(ClientTraceContext, {
    default: ClientTraceContext.Continue
  })
});

export const telemetryInstrumentationsConfig = defineConfig(
  'telemetry.instrumentations',
  {
    /** Trace and measure the requests of the HTTP server. Default: `true`. */
    HTTP: Type.Boolean({ default: true }),
    /** Trace and measure the database operations. Default: `true`. */
    DATABASE: Type.Boolean({ default: true }),
    /** Trace and measure the queue jobs, carrying the trace from the sender to the worker. Default: `true`. */
    QUEUE: Type.Boolean({ default: true }),
    /** Trace and measure the runs of the scheduled jobs. Default: `true`. */
    SCHEDULER: Type.Boolean({ default: true }),
    /** Trace the emails the mailer sends. Default: `true`. */
    MAILER: Type.Boolean({ default: true }),
    /** Trace the text messages the SMS sender sends. Default: `true`. */
    SMS: Type.Boolean({ default: true }),
    /** Count the cache hits and misses. Default: `true`. */
    CACHE: Type.Boolean({ default: true }),
    /** Trace the tasks of `weaver run`. Default: `true`. */
    TASK: Type.Boolean({ default: true }),
    /** Trace the realtime actions and streams, and measure the realtime connections, events and streams. Default:
     * `true`. */
    REALTIME: Type.Boolean({ default: true }),
    /** Trace and measure the calls of the AI models, their tokens and the tool calls. Default: `true`. */
    AI: Type.Boolean({ default: true }),
    /** Trace and measure the calls of the MCP server. Default: `true`. */
    MCP: Type.Boolean({ default: true }),
    /** Count the audit log entries written and dropped. Default: `true`. */
    AUDIT: Type.Boolean({ default: true }),
    /** Trace the requests to the payment gateways, and count the payments and the webhook events. Default: `true`. */
    PAYMENTS: Type.Boolean({ default: true }),
    /** Trace the calls of the blockchain networks, and count the transactions and the contract events. Default:
     * `true`. */
    BLOCKCHAIN: Type.Boolean({ default: true }),
    /** Trace the calls of the messaging channels and the handling of the received messages, and count the messages.
     * Default: `true`. */
    MESSAGING: Type.Boolean({ default: true }),
    /** Measure the process: its CPU and memory, the event loop and the V8 heap. Default: `true`. */
    PROCESS: Type.Boolean({ default: true })
  }
);

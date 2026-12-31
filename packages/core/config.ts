/** The config sections of core, importable without loading the runtime, i.e. by the CLI. */
export * from './cache/cache-config';
export * from './events/events-config';
export * from './health/health-config';
export * from './locale/locale-config';
export * from './mailer/mailer-config';
export * from './maintenance/maintenance-config';
export * from './memory/memory-config';
export * from './pubsub/pubsub-config';
export * from './queue/queue-config';
export * from './scheduler/scheduler-config';
export * from './security/security-store-config';
export * from './security/session-store-config';
export * from './sms/sms-config';
export * from './storage/storage-config';
export * from './template/template-config';
export * from './timeseries/timeseries-config';
// The sections of the instrumentation, defined by common for every package
export {
  telemetryConfig,
  telemetryInstrumentationsConfig
} from '@appweaver/common';

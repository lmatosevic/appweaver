import path from 'node:path';
import {
  Cache,
  defineModule,
  Events,
  Mailer,
  Memory,
  PubSub,
  Queue,
  Scheduler,
  SecurityStore,
  SmsSender,
  Storage,
  telemetryConfig,
  telemetryInstrumentationsConfig,
  TemplateEngine,
  TimeSeries
} from '@appweaver/common';
import { cacheConfig } from '../cache/cache-config';
import { eventsConfig } from '../events/events-config';
import { healthConfig, healthMetricsConfig } from '../health/health-config';
import { localeConfig } from '../locale/locale-config';
import { maintenanceConfig } from '../maintenance/maintenance-config';
import { mailerConfig } from '../mailer/mailer-config';
import { memoryConfig } from '../memory/memory-config';
import { pubsubConfig } from '../pubsub/pubsub-config';
import { queueConfig } from '../queue/queue-config';
import { schedulerConfig } from '../scheduler/scheduler-config';
import { securityStoreConfig } from '../security/security-store-config';
import { smsConfig } from '../sms/sms-config';
import { storageConfig } from '../storage/storage-config';
import { templateConfig } from '../template/template-config';
import { timeseriesConfig } from '../timeseries/timeseries-config';

/** The runtime every application has, with the in-process drivers the `auto` providers fall back to. */
export default defineModule({
  name: '@appweaver/core',
  tasks: path.join(__dirname, '../tasks'),
  config: [
    memoryConfig,
    cacheConfig,
    eventsConfig,
    pubsubConfig,
    storageConfig,
    securityStoreConfig,
    queueConfig,
    mailerConfig,
    smsConfig,
    templateConfig,
    schedulerConfig,
    localeConfig,
    healthConfig,
    healthMetricsConfig,
    timeseriesConfig,
    maintenanceConfig,
    telemetryConfig,
    telemetryInstrumentationsConfig
  ],
  loggers: [
    'app',
    'cache',
    'events',
    'health',
    'locale',
    'mailer',
    'maintenance',
    'pubsub',
    'queue',
    'sms',
    'storage',
    'timeseries'
  ],
  contracts: [
    { contract: Memory, provider: () => memoryConfig.PROVIDER },
    { contract: Cache, provider: () => cacheConfig.PROVIDER },
    { contract: Events, provider: () => eventsConfig.PROVIDER },
    { contract: PubSub, provider: () => pubsubConfig.PROVIDER },
    { contract: Storage, provider: () => storageConfig.PROVIDER },
    { contract: SecurityStore, provider: () => securityStoreConfig.PROVIDER },
    { contract: Queue, provider: () => queueConfig.PROVIDER },
    { contract: Mailer, provider: () => mailerConfig.PROVIDER },
    { contract: SmsSender, provider: () => smsConfig.PROVIDER },
    { contract: TemplateEngine, provider: () => templateConfig.PROVIDER },
    { contract: Scheduler, provider: () => schedulerConfig.PROVIDER },
    { contract: TimeSeries, provider: () => timeseriesConfig.PROVIDER }
  ],
  providers: [
    {
      contract: Memory,
      name: 'memory',
      load: () => import('../memory/in-memory'),
      auto: 'fallback'
    },
    {
      contract: Cache,
      name: 'memory',
      load: () => import('../cache/memory-cache'),
      auto: 'fallback'
    },
    {
      contract: Events,
      name: 'node',
      load: () => import('../events/node-events'),
      auto: 'fallback'
    },
    {
      contract: PubSub,
      name: 'memory',
      load: () => import('../pubsub/memory-pubsub'),
      auto: 'fallback'
    },
    {
      contract: Storage,
      name: 'local',
      load: () => import('../storage/filesystem-storage'),
      auto: 'fallback'
    },
    {
      contract: SecurityStore,
      name: 'memory',
      load: () => import('../security/store/memory-security-store'),
      auto: false
    },
    {
      contract: Queue,
      name: 'memory',
      load: () => import('../queue/memory-queue'),
      auto: 'fallback'
    },
    {
      contract: Mailer,
      name: 'json',
      load: () => import('../mailer/json-mailer'),
      auto: false
    },
    {
      contract: SmsSender,
      name: 'json',
      load: () => import('../sms/json-sms'),
      auto: false
    },
    {
      contract: TimeSeries,
      name: 'memory',
      load: () => import('../timeseries/memory-time-series'),
      auto: false
    }
  ],
  services: [
    { load: () => import('../locale/locale-service') },
    { load: () => import('../cache/cache-service'), requires: [Cache] },
    {
      load: () => import('../mailer/email-service'),
      requires: [Mailer, Queue]
    },
    {
      load: () => import('../sms/sms-service'),
      requires: [SmsSender, Queue]
    },
    { load: () => import('../health/health-service') },
    { load: () => import('../health/system-metrics-service') },
    { load: () => import('../health/health-listener') },
    {
      load: () => import('../timeseries/time-series-service'),
      requires: [TimeSeries]
    },
    { load: () => import('../maintenance/maintenance-service') }
  ]
});

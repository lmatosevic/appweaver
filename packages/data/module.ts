import {
  AudioProcessor,
  Database,
  defineModule,
  ImageProcessor,
  SecurityStore,
  SessionStore,
  Storage,
  TimeSeries,
  VideoProcessor
} from '@appweaver/common';
import {
  auditAuthConfig,
  auditChangesConfig,
  auditConfig,
  auditCustomConfig,
  auditReadConfig,
  auditRoutesConfig,
  auditWriteConfig
} from './audit/audit-config';
import { databaseConfig } from './database/database-config';
import { exportConfig } from './export/export-config';
import { resourceConfig } from './resource/resource-config';
import {
  apiKeyConfig,
  passwordConfig,
  systemConfig
} from './security/auth-config';
import { spatialConfig } from './spatial/spatial-config';
import { audioConfig } from './storage/audio-config';
import { fileProcessingConfig } from './storage/file-processing-config';
import { fileVersionsConfig } from './storage/file-versions-config';
import { imageConfig } from './storage/image-config';
import { videoConfig } from './storage/video-config';
import { tenancyConfig } from './tenancy/tenancy-config';
import { databaseSeriesConfig } from './timeseries/database-series-config';
import { timescaleConfig } from './timeseries/timescale-config';

/** The database, the resources and the auth data model, built on Prisma. */
export default defineModule({
  name: '@appweaver/data',
  config: [
    databaseConfig,
    resourceConfig,
    exportConfig,
    imageConfig,
    audioConfig,
    videoConfig,
    fileProcessingConfig,
    fileVersionsConfig,
    passwordConfig,
    apiKeyConfig,
    systemConfig,
    databaseSeriesConfig,
    timescaleConfig,
    spatialConfig,
    auditConfig,
    auditChangesConfig,
    auditAuthConfig,
    auditReadConfig,
    auditWriteConfig,
    auditCustomConfig,
    auditRoutesConfig,
    tenancyConfig
  ],
  loggers: [
    'database',
    'resource',
    'storage',
    'timeseries',
    'spatial',
    'audit',
    'security'
  ],
  contracts: [
    { contract: Database, provider: () => databaseConfig.PROVIDER },
    { contract: ImageProcessor, provider: () => imageConfig.PROVIDER },
    { contract: AudioProcessor, provider: () => audioConfig.PROVIDER },
    { contract: VideoProcessor, provider: () => videoConfig.PROVIDER }
  ],
  providers: [
    {
      contract: Database,
      name: 'prisma',
      load: () => import('./database/prisma-database')
    },
    {
      contract: SecurityStore,
      name: 'database',
      load: () => import('./security/store/database-security-store'),
      auto: 'fallback'
    },
    // Selected by `auto` before the `memory` store of core, unless the instances share a memory
    {
      contract: SessionStore,
      name: 'database',
      load: () => import('./security/store/database-session-store')
    },
    {
      contract: TimeSeries,
      name: 'database',
      load: () => import('./timeseries/database-time-series'),
      auto: 'fallback'
    },
    {
      contract: TimeSeries,
      name: 'timescale',
      load: () => import('./timeseries/timescale-time-series'),
      auto: false
    }
  ],
  services: [
    {
      load: () => import('./storage/file-processing-service'),
      requires: [Database, Storage]
    },
    {
      load: () => import('./storage/file-service'),
      requires: [Database, Storage]
    },
    { load: () => import('./export/export-service'), requires: [Database] },
    { load: () => import('./spatial/spatial-service'), requires: [Database] },
    {
      load: () => import('./search/full-text-service'),
      requires: [Database]
    },
    { load: () => import('./audit/audit-service'), requires: [Database] }
  ],
  setup: async (context) => {
    (
      await import('./maintenance/maintenance-jobs')
    ).defineDataMaintenanceJobs();
    await (
      await import('./resource/load-data-resources')
    ).loadDataResources(context);
  },
  resources: () => import('./resources')
});

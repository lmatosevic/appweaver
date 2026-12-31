import {
  Database,
  ResourceId,
  ResourceModel,
  SecurityStore,
  SessionStore,
  softDeletePurgeAfter,
  TimeSeries,
  uncapitalize
} from '@appweaver/common';
import { defineMaintenanceJob, inject } from '@appweaver/core';
import { context } from '@appweaver/core/internal';
import { AuditService } from '../audit/audit-service';
import type { PrismaDatabase } from '../database/prisma-database';
import { FileProcessingService } from '../storage/file-processing-service';
import { FileService } from '../storage/file-service';

type RetentionStore = {
  hasRetention(): boolean;
  purge(now?: Date, batchSize?: number): Promise<number>;
};
type TokenStore = {
  deleteExpiredTokens(now: Date, batchSize: number): Promise<number>;
};
type ExpiringSessionStore = {
  deleteExpiredSessions(now: Date, batchSize: number): Promise<number>;
};

/**
 * Registers the maintenance jobs of the data module: the retention deletes of the audit log and the time series, the
 * expired file versions, one-time tokens and sessions, the files whose background processing did not complete, and the
 * purge of the soft deleted records past their `purgeAfter`.
 */
export function defineDataMaintenanceJobs(): void {
  defineMaintenanceJob({
    name: 'auditRetention',
    description:
      'Deletes the audit log entries older than the retention of their category.',
    schedule: '1h',
    applies: () => inject(AuditService, false)?.hasRetention() ?? false,
    run: ({ now, batchSize }) => inject(AuditService).purge(now, batchSize)
  });

  defineMaintenanceJob({
    name: 'timeseriesRetention',
    description:
      'Deletes the time series points older than the retention of their model (the database provider).',
    schedule: '1h',
    applies: () => retentionStore()?.hasRetention() ?? false,
    run: ({ now, batchSize }) => retentionStore()!.purge(now, batchSize)
  });

  defineMaintenanceJob({
    name: 'fileVersionsPrune',
    description:
      'Deletes the file versions older than the maxAge of their field.',
    schedule: '1h',
    applies: () => inject(FileService, false)?.hasExpiringVersions() ?? false,
    run: ({ now, batchSize }) =>
      inject(FileService).pruneExpiredVersions(now, batchSize)
  });

  defineMaintenanceJob({
    name: 'fileProcessing',
    description:
      'Sends the files whose background processing did not complete to the queue again.',
    schedule: '5m',
    applies: () => {
      const processing = inject(FileProcessingService, false);
      return (
        (processing?.hasBackgroundFields() && processing.canDefer()) ?? false
      );
    },
    run: ({ now, batchSize }) =>
      inject(FileProcessingService).recover(now, batchSize)
  });

  defineMaintenanceJob({
    name: 'oneTimeTokens',
    description: 'Deletes the expired one-time tokens of the database.',
    schedule: '1h',
    // An application without an auth model has no table of the tokens
    applies: () =>
      tokenStore() !== undefined && context.resource.models.has('OneTimeToken'),
    run: ({ now, batchSize }) =>
      tokenStore()!.deleteExpiredTokens(now, batchSize)
  });

  defineMaintenanceJob({
    name: 'authSessions',
    description:
      'Deletes the expired sessions of the refresh tokens of the database.',
    schedule: '1h',
    // An application without an auth model has no table of the sessions
    applies: () =>
      context.resource.models.has('AuthSession') &&
      sessionStore() !== undefined,
    run: ({ now, batchSize }) =>
      sessionStore()!.deleteExpiredSessions(now, batchSize)
  });

  defineMaintenanceJob({
    name: 'softDeletePurge',
    description:
      'Removes the soft deleted records of the models with a softDelete.purgeAfter, once deleted for it.',
    schedule: '1d',
    applies: () => purgedModels().length > 0,
    run: async ({ now, batchSize }) => {
      let count = 0;
      for (const model of purgedModels()) {
        count += await purgeDeleted(model, now, batchSize);
      }
      return count;
    }
  });
}

/** The time series provider when it deletes its expired points itself. */
function retentionStore(): RetentionStore | undefined {
  const store = inject(TimeSeries, false) as
    | Partial<RetentionStore>
    | undefined;
  return typeof store?.hasRetention === 'function'
    ? (store as RetentionStore)
    : undefined;
}

/** The security store when it keeps the one-time tokens in the database. */
function tokenStore(): TokenStore | undefined {
  const store = inject(SecurityStore, false) as Partial<TokenStore> | undefined;
  return typeof store?.deleteExpiredTokens === 'function'
    ? (store as TokenStore)
    : undefined;
}

/** The session store when it keeps the sessions in the database. */
function sessionStore(): ExpiringSessionStore | undefined {
  const store = inject(SessionStore, false) as
    | Partial<ExpiringSessionStore>
    | undefined;
  return typeof store?.deleteExpiredSessions === 'function'
    ? (store as ExpiringSessionStore)
    : undefined;
}

function purgedModels(): ResourceModel[] {
  return [...context.resource.models.values()].filter(
    (model) => softDeletePurgeAfter(model.config) !== undefined
  );
}

/** Removes the records of a model soft deleted before its `purgeAfter`, in batches. */
async function purgeDeleted(
  model: ResourceModel,
  now: Date,
  batchSize: number
): Promise<number> {
  const before = new Date(now.getTime() - softDeletePurgeAfter(model.config)!);
  const database: PrismaDatabase = inject(Database as any);
  const client: Record<string, any> = database.client();
  const delegate = client[uncapitalize(model.name)];
  let count = 0;
  for (;;) {
    const deleted: { id: unknown }[] = await delegate.findMany({
      where: { deletedAt: { lt: before } },
      select: { id: true },
      take: batchSize
    });
    if (deleted.length === 0) {
      break;
    }
    const ids = deleted.map(({ id }) => id as ResourceId);
    const removed = await delegate.deleteMany({ where: { id: { in: ids } } });
    count += removed.count;
    // The files of the records go with them, as on a delete of the API
    if (model.config.files) {
      await inject(FileService, false)?.deleteResourcesFiles(model.name, ids);
    }
    if (deleted.length < batchSize) {
      break;
    }
  }
  return count;
}

import { configOverrides, Database, Queue } from '@appweaver/common';
import {
  currentAuthUser,
  define,
  runAs,
  runInRequestScope
} from '@appweaver/core';
import {
  currentTransaction,
  runInTransaction,
  settleTransaction
} from '@appweaver/core/internal';
import {
  createDatabaseStub,
  DatabaseStub,
  linkModels,
  recordTelemetry,
  resetContext
} from '@appweaver/testing';
import { AuditService } from '../../audit/audit-service';
import { createModel } from '../../factory/create-model';

describe('audit-service', () => {
  let db: DatabaseStub;
  let service: AuditService;

  const user = { id: 7, email: 'user@test.com', roles: [] };

  /** The rows written by the `createMany` of a model, of every flush so far. */
  const written = (model: 'AuditLog' | 'AuditChange'): any[] =>
    db.queries
      .filter((query) => query.model === model && query.method === 'createMany')
      .flatMap((query) => query.args.data);

  beforeEach(() => {
    resetContext();
    configOverrides.AUDIT_ENABLED = true;

    db = createDatabaseStub(['AuditLog', 'AuditChange', 'Post']);
    define(db.database, Database as any);

    createModel({
      name: 'Post',
      scalars: {
        title: { type: 'string' },
        secret: { type: 'string', hidden: true }
      }
    });
    linkModels();

    service = new AuditService();
  });

  afterEach(async () => {
    await service.onDestroy();
    for (const key of Object.keys(configOverrides)) {
      delete configOverrides[key];
    }
  });

  afterAll(() => {
    resetContext();
  });

  describe('enabled', () => {
    test('follows audit.enabled', () => {
      expect(service.enabled).toBe(true);

      configOverrides.AUDIT_ENABLED = false;

      expect(service.enabled).toBe(false);
    });
  });

  describe('isCategoryEnabled', () => {
    test('reads the switch of the category, read being off by default', () => {
      expect(service.isCategoryEnabled('write')).toBe(true);
      expect(service.isCategoryEnabled('read')).toBe(false);

      configOverrides.AUDIT_AUTH_ENABLED = false;

      expect(service.isCategoryEnabled('auth')).toBe(false);
    });

    test('is false for every category with the audit log disabled', () => {
      configOverrides.AUDIT_ENABLED = false;

      expect(service.isCategoryEnabled('write')).toBe(false);
    });
  });

  describe('isExcluded', () => {
    test('excludes the audit models and the configured models', () => {
      configOverrides.AUDIT_EXCLUDE_MODELS = ['session'];

      expect(service.isExcluded('AuditLog')).toBe(true);
      expect(service.isExcluded('Session', 'update')).toBe(true);
      expect(service.isExcluded('Post', 'update')).toBe(false);
    });

    test('excludes the actions of every model or of one', () => {
      configOverrides.AUDIT_EXCLUDE_ACTIONS = ['auth.refresh', 'Post.update'];

      expect(service.isExcluded(undefined, 'auth.refresh')).toBe(true);
      expect(service.isExcluded('Post', 'update')).toBe(true);
      expect(service.isExcluded('Tag', 'update')).toBe(false);
      expect(service.isExcluded()).toBe(false);
    });
  });

  describe('record', () => {
    test('writes the entry with the user and the scope of the call', async () => {
      const recorded = runInRequestScope(
        {
          source: 'job',
          ip: '10.0.0.7',
          userAgent: 'worker',
          requestId: 'req-1'
        },
        () =>
          runAs(user, () =>
            service.record({
              category: 'custom',
              action: 'invoice.sent',
              model: 'Invoice',
              resourceId: 5,
              metadata: { total: 10 }
            })
          )
      );
      await service.flush();

      expect(recorded).toBe(true);
      const [row] = written('AuditLog');
      expect(row).toMatchObject({
        category: 'custom',
        source: 'job',
        action: 'invoice.sent',
        model: 'Invoice',
        resourceId: '5',
        userId: '7',
        ip: '10.0.0.7',
        userAgent: 'worker',
        requestId: 'req-1',
        metadata: { total: 10 }
      });
      expect(row.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(row.createdAt).toBeInstanceOf(Date);
      expect(row).not.toHaveProperty('authType');
    });

    test('takes the user a sign-in named in the scope without an authenticated one', async () => {
      runInRequestScope({ source: 'http', userId: 3 }, () =>
        service.record({ category: 'custom' })
      );
      runInRequestScope({ source: 'http', userId: 3 }, () =>
        runAs(user, () => service.record({ category: 'custom' }))
      );
      await service.flush();

      expect(written('AuditLog').map((row) => row.userId)).toEqual(['3', '7']);
    });

    test('records the source system outside of a scope', async () => {
      service.record({ category: 'custom', action: 'cleanup' });
      await service.flush();

      expect(written('AuditLog')[0]).toMatchObject({ source: 'system' });
      expect(written('AuditLog')[0]).not.toHaveProperty('userId');
    });

    test('redacts and truncates the query, the body and the metadata', async () => {
      configOverrides.AUDIT_MAX_VALUE_SIZE = 50;

      service.record({
        category: 'write',
        query: { token: 'abc', page: '1' },
        body: { password: 'Secret1!', code: '123456' },
        metadata: { text: 'x'.repeat(100) },
        userAgent: 'a'.repeat(2000)
      });
      await service.flush();

      const [row] = written('AuditLog');
      expect(row.query).toEqual({ token: '[Redacted]', page: '1' });
      expect(row.body).toEqual({ password: '[Redacted]', code: '[Redacted]' });
      expect(row.metadata).toBe('[Truncated: 111 characters]');
      expect(row.userAgent).toHaveLength(1024);
    });

    test('anonymizes the client address when configured', async () => {
      configOverrides.AUDIT_ANONYMIZE_IP = true;

      service.record({ category: 'custom', ip: '192.168.1.42' });
      await service.flush();

      expect(written('AuditLog')[0].ip).toBe('192.168.1.0');
    });

    test('skips a disabled category, an excluded action and an excluded scope', async () => {
      configOverrides.AUDIT_EXCLUDE_ACTIONS = ['invoice.sent'];

      expect(service.record({ category: 'read' })).toBe(false);
      expect(
        service.record({ category: 'custom', action: 'invoice.sent' })
      ).toBe(false);
      expect(
        runInRequestScope({ source: 'http', excluded: true }, () =>
          service.record({ category: 'custom' })
        )
      ).toBe(false);
      await service.flush();

      expect(written('AuditLog')).toHaveLength(0);
    });
  });

  describe('recordChange', () => {
    test('records a change outside of a request with an entry of its own', async () => {
      runAs(user, () =>
        service.recordChange('Post', 'create', undefined, {
          id: 1,
          title: 'First',
          secret: 'hidden'
        })
      );
      await service.flush();

      const [log] = written('AuditLog');
      expect(log).toMatchObject({
        category: 'change',
        source: 'system',
        action: 'create',
        model: 'Post',
        resourceId: '1',
        userId: '7'
      });
      expect(written('AuditChange')).toEqual([
        expect.objectContaining({
          auditLogId: log.id,
          model: 'Post',
          resourceId: '1',
          action: 'create',
          diff: { title: { to: 'First' }, secret: { to: '[Redacted]' } }
        })
      ]);
    });

    test('writes the tenant of the user on the entry and its changes with the tenancy on', async () => {
      configOverrides.TENANCY_ENABLED = true;
      createModel({ name: 'Tenant', scalars: { name: { type: 'string' } } });
      createModel({ name: 'AuditLog', tenant: true });
      createModel({ name: 'AuditChange', tenant: true });
      linkModels();
      const record = (title: string) =>
        service.recordChange('Post', 'create', undefined, { id: 1, title });

      runAs({ ...user, tenantId: 3 }, () => record('First'));
      // Without a tenant, the entry belongs to none
      runAs(user, () => record('Second'));
      await service.flush();

      const [first, second] = written('AuditLog');
      expect(first.tenantId).toBe(3);
      expect(second).not.toHaveProperty('tenantId');
      const [firstChange, secondChange] = written('AuditChange');
      expect(firstChange).toMatchObject({ auditLogId: first.id, tenantId: 3 });
      expect(secondChange).not.toHaveProperty('tenantId');
    });

    test('writes the tenant of the user a call signs in, or the one the entry names', async () => {
      configOverrides.TENANCY_ENABLED = true;
      createModel({ name: 'Tenant', scalars: { name: { type: 'string' } } });
      createModel({ name: 'AuditLog', tenant: true });
      createModel({ name: 'AuditChange', tenant: true });
      linkModels();

      // A sign-in: no user is authenticated, the scope names the one signed in
      runInRequestScope({ source: 'http', userId: 7, tenantId: 3 }, () =>
        service.record({ category: 'auth', action: 'auth.login' })
      );
      // The tenant of the authenticated user comes first
      runInRequestScope({ source: 'http', tenantId: 3 }, () =>
        runAs({ ...user, tenantId: 4 }, () =>
          service.record({ category: 'custom', action: 'report.sent' })
        )
      );
      // An entry of a job names its tenant itself
      service.record({ category: 'custom', action: 'import', tenantId: 5 });
      await service.flush();

      expect(written('AuditLog').map(({ tenantId }) => tenantId)).toEqual([
        3, 4, 5
      ]);
    });

    test('writes the tenant on the entry alone when its changes belong to none', async () => {
      configOverrides.TENANCY_ENABLED = true;
      createModel({ name: 'Tenant', scalars: { name: { type: 'string' } } });
      createModel({ name: 'AuditLog', tenant: true });
      createModel({ name: 'AuditChange', tenant: false });
      linkModels();

      runAs({ ...user, tenantId: 3 }, () =>
        service.recordChange('Post', 'create', undefined, { id: 1, title: 'A' })
      );
      await service.flush();

      expect(written('AuditLog')[0].tenantId).toBe(3);
      expect(written('AuditChange')[0]).not.toHaveProperty('tenantId');
    });

    test('records a change with the entry of its request', async () => {
      service.open('request-1');
      runInRequestScope({ source: 'http', auditId: 'request-1' }, () => {
        service.recordChange(
          'Post',
          'update',
          { id: 1, title: 'First' },
          { id: 1, title: 'Second' }
        );
      });
      service.close('request-1', {
        category: 'write',
        action: 'update',
        model: 'Post'
      });
      await service.flush();

      expect(written('AuditLog')).toEqual([
        expect.objectContaining({
          id: 'request-1',
          category: 'write',
          resourceId: '1'
        })
      ]);
      expect(written('AuditChange')).toEqual([
        expect.objectContaining({
          auditLogId: 'request-1',
          diff: { title: { from: 'First', to: 'Second' } }
        })
      ]);
    });

    test('keeps the resource of an entry changing several records unset', async () => {
      service.open('request-1');
      runInRequestScope({ source: 'http', auditId: 'request-1' }, () => {
        service.recordChange('Post', 'create', undefined, {
          id: 1,
          title: 'A'
        });
        service.recordChange('Post', 'create', undefined, {
          id: 2,
          title: 'B'
        });
      });
      service.close('request-1', {
        category: 'write',
        action: 'bulkCreate',
        model: 'Post'
      });
      await service.flush();

      expect(written('AuditLog')[0]).not.toHaveProperty('resourceId');
      expect(written('AuditChange')).toHaveLength(2);
    });

    test('records the changes of a request without an entry with entries of their own', async () => {
      service.open('request-1');
      runInRequestScope(
        {
          source: 'http',
          auditId: 'request-1',
          action: 'update',
          ip: '1.2.3.4'
        },
        () =>
          service.recordChange(
            'Post',
            'delete',
            { id: 1, title: 'A' },
            undefined
          )
      );
      service.close('request-1');
      await service.flush();

      const [log] = written('AuditLog');
      expect(log).toMatchObject({
        category: 'change',
        source: 'http',
        action: 'update',
        ip: '1.2.3.4'
      });
      expect(log.id).not.toBe('request-1');
      expect(written('AuditChange')[0]).toMatchObject({
        auditLogId: log.id,
        diff: { title: { from: 'A' } }
      });
    });

    test('waits for the commit of the transaction', async () => {
      const transaction = {
        commitCallbacks: new Map(),
        rollbackCallbacks: []
      } as any;

      runInTransaction(transaction, () =>
        service.recordChange('Post', 'create', undefined, { id: 1, title: 'A' })
      );
      await service.flush();
      expect(written('AuditChange')).toHaveLength(0);

      await settleTransaction(transaction, true);
      await service.flush();
      expect(written('AuditChange')).toHaveLength(1);
    });

    test('skips an update changing nothing, an unknown model and a record without an id', async () => {
      service.recordChange(
        'Post',
        'update',
        { id: 1, title: 'A' },
        { id: 1, title: 'A' }
      );
      service.recordChange('Missing', 'create', undefined, { id: 1 });
      service.recordChange('Post', 'create', undefined, { title: 'A' });
      await service.flush();

      expect(written('AuditLog')).toHaveLength(0);
    });

    test('skips the changes with audit.changes disabled, excluded or in an excluded scope', async () => {
      configOverrides.AUDIT_EXCLUDE_MODELS = ['Post'];
      service.recordChange('Post', 'create', undefined, { id: 1, title: 'A' });
      delete configOverrides.AUDIT_EXCLUDE_MODELS;

      runInRequestScope({ source: 'http', excluded: true }, () =>
        service.recordChange('Post', 'create', undefined, { id: 2, title: 'B' })
      );

      configOverrides.AUDIT_CHANGES_ENABLED = false;
      service.recordChange('Post', 'create', undefined, { id: 3, title: 'C' });
      await service.flush();

      expect(written('AuditLog')).toHaveLength(0);
    });
  });

  describe('open / close', () => {
    test('records nothing with the audit log disabled', async () => {
      configOverrides.AUDIT_ENABLED = false;
      service.open('request-1');

      expect(service.close('request-1', { category: 'write' })).toBe(false);
      await service.flush();
      expect(written('AuditLog')).toHaveLength(0);
    });
  });

  describe('flush', () => {
    test('writes the entries in batches of audit.batchSize', async () => {
      configOverrides.AUDIT_BATCH_SIZE = 2;

      for (let i = 0; i < 3; i++) {
        service.record({ category: 'custom', action: `action.${i}` });
      }
      await service.flush();

      const batches = db.queries.filter(
        (query) => query.model === 'AuditLog' && query.method === 'createMany'
      );
      expect(batches.map((batch) => batch.args.data.length)).toEqual([2, 1]);
    });

    test('writes outside of the transaction and the user of the call flushing', async () => {
      const calls: unknown[] = [];
      const client = db.database.client.bind(db.database);
      jest.spyOn(db.database, 'client').mockImplementation(() => {
        calls.push(currentTransaction(), currentAuthUser());
        return client();
      });
      const transaction = { commitCallbacks: new Map(), rollbackCallbacks: [] };
      service.record({ category: 'custom' });

      await runInTransaction(transaction as any, () =>
        runAs(user, () => service.flush())
      );

      expect(written('AuditLog')).toHaveLength(1);
      expect(calls).toEqual([undefined, undefined]);
    });

    test('shares a flush in progress', async () => {
      service.record({ category: 'custom' });

      await Promise.all([service.flush(), service.flush()]);

      expect(written('AuditLog')).toHaveLength(1);
    });

    test('buffers a failed batch again once, then drops it', async () => {
      db.setResult('AuditLog', 'createMany', new Error('database down'));
      service.record({ category: 'custom' });

      await service.flush();
      await service.flush();
      db.setResult('AuditLog', 'createMany', undefined);
      await service.flush();

      const attempts = db.queries.filter(
        (query) => query.model === 'AuditLog' && query.method === 'createMany'
      );
      expect(attempts).toHaveLength(2);
    });

    test('drops the oldest entries while the buffer is full, counted in a metric', async () => {
      const telemetry = recordTelemetry();
      configOverrides.AUDIT_MAX_BUFFER = 1;
      configOverrides.AUDIT_BATCH_SIZE = 10;

      expect(service.record({ category: 'custom', action: 'first' })).toBe(
        true
      );
      expect(service.record({ category: 'custom', action: 'second' })).toBe(
        true
      );
      await service.flush();

      expect(written('AuditLog')).toEqual([
        expect.objectContaining({ action: 'second' })
      ]);
      expect(
        (await telemetry.metric('appweaver.audit.dropped'))?.dataPoints[0].value
      ).toBe(1);
      expect(
        (await telemetry.metric('appweaver.audit.written'))?.dataPoints[0].value
      ).toBe(1);
      await telemetry.stop();
    });

    test('compares the states of a record when it writes them, off the request', async () => {
      const previous = { id: 1, title: 'A' };
      const current = { id: 1, title: 'B' };
      service.recordChange('Post', 'update', previous, current);
      expect(written('AuditChange')).toHaveLength(0);

      await service.flush();

      expect(written('AuditChange')).toEqual([
        expect.objectContaining({
          resourceId: '1',
          action: 'update',
          diff: { title: { from: 'A', to: 'B' } }
        })
      ]);
    });

    test('records the states of a record as they were, whatever changes them later', async () => {
      const current = { id: 1, title: 'B', tags: ['x'] };
      service.recordChange('Post', 'update', { id: 1, title: 'A' }, current);
      current.title = 'C';
      current.tags.push('y');

      await service.flush();

      expect(written('AuditChange')[0].diff).toEqual({
        title: { from: 'A', to: 'B' }
      });
    });

    test('counts the changes of the entries in the buffer, and keeps the first ones of a request', async () => {
      configOverrides.AUDIT_MAX_BUFFER = 3;
      configOverrides.AUDIT_BATCH_SIZE = 10;
      service.record({ category: 'custom', action: 'dropped' });
      service.open('req-1');
      runInRequestScope({ source: 'http', auditId: 'req-1' }, () => {
        for (let id = 1; id <= 4; id++) {
          service.recordChange('Post', 'create', undefined, {
            id,
            title: `${id}`
          });
        }
      });
      service.close('req-1', { category: 'write', action: 'create' });
      await service.flush();

      expect(written('AuditLog')).toEqual([
        expect.objectContaining({ action: 'create' })
      ]);
      expect(written('AuditChange').map((row) => row.resourceId)).toEqual([
        '1',
        '2',
        '3'
      ]);
    });

    test('keeps the entry of a request whose update changed nothing, without the change', async () => {
      service.open('req-1');
      runInRequestScope({ source: 'http', auditId: 'req-1' }, () =>
        service.recordChange(
          'Post',
          'update',
          { id: 1, title: 'A' },
          { id: 1, title: 'A' }
        )
      );
      service.close('req-1', { category: 'write', action: 'update' });
      await service.flush();

      expect(written('AuditLog')).toHaveLength(1);
      expect(written('AuditChange')).toHaveLength(0);
    });
  });

  describe('writeVia queue', () => {
    let queue: { sendJob: jest.Mock; addWorker: jest.Mock };
    let jobs: any[];

    beforeEach(() => {
      jobs = [];
      queue = {
        sendJob: jest.fn(async (data) => {
          jobs.push(data);
        }),
        addWorker: jest.fn()
      };
      define({ get: jest.fn(() => queue) } as any, Queue as any);
      configOverrides.AUDIT_WRITE_VIA = 'queue';
    });

    test('sends the batches to the audit queue, written by its worker', async () => {
      service.onReady();
      service.record({ category: 'custom', action: 'sent' });
      await service.flush();

      expect(written('AuditLog')).toHaveLength(0);
      expect(jobs).toEqual([
        { logs: [expect.objectContaining({ action: 'sent' })], changes: [] }
      ]);

      const [worker] = queue.addWorker.mock.calls[0];
      await worker({ data: jobs[0] });
      expect(written('AuditLog')).toHaveLength(1);
    });

    test('writes the entries itself once the application stops', async () => {
      service.onReady();
      service.record({ category: 'custom', action: 'sent' });

      await service.onShutdown();
      service.record({ category: 'custom', action: 'late' });
      await service.onDestroy();

      expect(jobs).toHaveLength(0);
      expect(written('AuditLog').map(({ action }) => action)).toEqual([
        'sent',
        'late'
      ]);
    });

    test('leaves the last entries to the worker of another application', async () => {
      configOverrides.AUDIT_WRITE_WORKER = false;
      service.onReady();
      service.record({ category: 'custom', action: 'sent' });

      await service.onShutdown();

      expect(jobs).toHaveLength(1);
      expect(written('AuditLog')).toHaveLength(0);
    });

    test('leaves the last entries to another instance when this one runs no worker', async () => {
      configOverrides.QUEUE_WORKERS = false;
      service.onReady();
      service.record({ category: 'custom', action: 'sent' });

      await service.onShutdown();

      expect(jobs).toHaveLength(1);
      expect(written('AuditLog')).toHaveLength(0);
    });

    test('adds no worker with audit.writeWorker off', () => {
      configOverrides.AUDIT_WRITE_WORKER = false;
      service.onReady();

      expect(queue.addWorker).not.toHaveBeenCalled();
    });

    test('fails to start without a queue', () => {
      resetContext();
      define(db.database, Database as any);

      expect(() => service.onReady()).toThrow(
        expect.objectContaining({ code: 'CONFIGURATION_INVALID' })
      );
    });
  });

  describe('purge', () => {
    test('deletes the entries older than the retention of their category, with their changes', async () => {
      configOverrides.AUDIT_RETENTION = '30d';
      configOverrides.AUDIT_AUTH_RETENTION = '365d';
      configOverrides.AUDIT_CUSTOM_RETENTION = '';
      const now = new Date('2026-11-21T00:00:00.000Z');
      db.setResult('AuditLog', 'findMany', (args: any) =>
        args.where.category.in.includes('auth')
          ? []
          : [{ id: 'a' }, { id: 'b' }]
      );

      const count = await service.purge(now);

      expect(count).toBe(2);
      const finds = db.queries.filter((query) => query.method === 'findMany');
      expect(finds.map((query) => query.args.where)).toEqual([
        {
          category: { in: ['auth'] },
          createdAt: { lt: new Date('2025-11-21T00:00:00.000Z') }
        },
        {
          category: { in: ['read', 'write', 'change', 'custom'] },
          createdAt: { lt: new Date('2026-10-22T00:00:00.000Z') }
        }
      ]);
      expect(db.lastQuery('deleteMany').args).toEqual({
        where: { id: { in: ['a', 'b'] } }
      });
      expect(
        db.queries.find((query) => query.model === 'AuditChange')?.args
      ).toEqual({ where: { auditLogId: { in: ['a', 'b'] } } });
    });

    test('keeps every entry without a retention', async () => {
      configOverrides.AUDIT_RETENTION = '';

      await expect(service.purge()).resolves.toBe(0);
      expect(db.queries).toHaveLength(0);
    });

    test('deletes the expired entries in batches', async () => {
      configOverrides.AUDIT_RETENTION = '1d';
      let calls = 0;
      db.setResult('AuditLog', 'findMany', () =>
        calls++ === 0
          ? Array.from({ length: 1000 }, (_, i) => ({ id: String(i) }))
          : []
      );

      await expect(service.purge()).resolves.toBe(1000);
      expect(calls).toBe(2);
    });
  });

  describe('onReady', () => {
    test('starts nothing with the audit log disabled', () => {
      configOverrides.AUDIT_ENABLED = false;

      service.onReady();

      expect(db.queries).toHaveLength(0);
    });

    test('tells whether a category keeps its entries for a time', () => {
      expect(service.hasRetention()).toBe(true);

      configOverrides.AUDIT_RETENTION = 0;
      expect(service.hasRetention()).toBe(false);

      configOverrides.AUDIT_AUTH_RETENTION = '1d';
      expect(service.hasRetention()).toBe(true);

      configOverrides.AUDIT_ENABLED = false;
      expect(service.hasRetention()).toBe(false);
    });

    test('deletes the expired entries in batches', async () => {
      configOverrides.AUDIT_RETENTION = '1d';
      let calls = 0;
      db.setResult('AuditLog', 'findMany', () =>
        calls++ === 0 ? [{ id: 'a' }, { id: 'b' }] : []
      );

      expect(await service.purge(new Date(), 2)).toBe(2);
      expect(calls).toBe(2);
      expect(db.lastQuery('findMany').args.take).toBe(2);
    });

    test('runs no flush timer while nothing is buffered', () => {
      jest.useFakeTimers();
      try {
        service.onReady();
        expect(jest.getTimerCount()).toBe(0);

        service.record({ category: 'custom' });
        expect(jest.getTimerCount()).toBe(1);
      } finally {
        jest.useRealTimers();
      }
    });

    test('writes the entries recorded after one flush interval', async () => {
      jest.useFakeTimers();
      try {
        configOverrides.AUDIT_FLUSH_INTERVAL = '2s';
        service.onReady();

        service.record({ category: 'custom' });
        await jest.advanceTimersByTimeAsync(1999);
        expect(written('AuditLog')).toHaveLength(0);

        await jest.advanceTimersByTimeAsync(1);
        expect(written('AuditLog')).toHaveLength(1);
        expect(jest.getTimerCount()).toBe(0);
      } finally {
        jest.useRealTimers();
      }
    });

    test('writes the entries recorded before the service was ready', async () => {
      jest.useFakeTimers();
      try {
        service.record({ category: 'custom' });
        expect(jest.getTimerCount()).toBe(0);

        service.onReady();
        await jest.advanceTimersByTimeAsync(1000);

        expect(written('AuditLog')).toHaveLength(1);
      } finally {
        jest.useRealTimers();
      }
    });

    test('rejects an interval that is not a duration', () => {
      configOverrides.AUDIT_FLUSH_INTERVAL = 'soon';

      expect(() => service.onReady()).toThrow(
        'AUDIT_FLUSH_INTERVAL: must be a duration, not "soon"'
      );
    });
  });

  describe('onShutdown', () => {
    test('writes the buffered entries', async () => {
      service.record({ category: 'custom' });

      await service.onShutdown();

      expect(written('AuditLog')).toHaveLength(1);
    });
  });
});

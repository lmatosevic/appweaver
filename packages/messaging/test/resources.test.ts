import {
  ActionType,
  AuthUser,
  configOverrides,
  ResourceModel
} from '@appweaver/common';
import { buildPrismaSchema } from '@appweaver/cli/generate/generate-prisma-schema';
import { context } from '@appweaver/core/internal';
import { createPolicy } from '@appweaver/data';
import { linkModels, resetContext } from '@appweaver/testing';
import { createRoutes } from '@appweaver/web';
import manifest from '../module';
import { clearMessagingOverrides } from './fixtures/messaging-app';

// The utils barrel of the CLI loads `fkill` (ESM only), which the schema builder never calls
jest.mock('../../cli/utils', () => {
  const pathUtil = jest.requireActual('../../cli/utils/path-util');
  return {
    ensureDirExists: pathUtil.ensureDirExists,
    relativePathFrom: pathUtil.relativePathFrom,
    runProcess: jest.fn()
  };
});

describe('resources', () => {
  let schema: string;
  let resources: Record<string, any>;

  beforeAll(async () => {
    resetContext();
    clearMessagingOverrides();
    configOverrides.MESSAGING_SENT_HISTORY_ENABLED = true;
    // Loaded here for the first time, the models registered into the reset context
    resources = (await manifest.resources!()) as Record<string, any>;
    linkModels();
    const models: Record<string, ResourceModel> = Object.fromEntries(
      context.resource.models
    );
    schema = buildPrismaSchema(models, 'prisma/schema.prisma', 'prisma/client');
  });

  afterAll(() => {
    resetContext();
  });

  const modelSchema = (name: string) =>
    new RegExp(`model ${name} \\{[^}]*\\}`).exec(schema)![0];

  test('declares the models of the inbox and of the sent messages', () => {
    expect([...context.resource.models.keys()].sort()).toEqual([
      'InboundMessage',
      'InboundMessageDelivery',
      'MessageCursor',
      'OutboundMessage'
    ]);
    expect([...context.resource.services.keys()].sort()).toEqual([
      'InboundMessage',
      'InboundMessageDelivery',
      'MessageCursor',
      'OutboundMessage'
    ]);
  });

  test('stores a sent message with its state and what its provider answered', () => {
    const message = modelSchema('OutboundMessage');

    expect(message).toMatch(/id\s+String\s+@id/);
    expect(message).toMatch(/toAddress\s+String\s/);
    expect(message).toMatch(/fromAddress\s+String\?/);
    expect(message).toMatch(/status\s+OutboundMessageStatus\s/);
    expect(message).toMatch(/attempts\s+Int\s+@default\(1\)/);
    expect(message).toMatch(/providerMessageId\s+String\?/);
    expect(message).toMatch(/sentAt\s+DateTime\?/);
    expect(message).toContain('@@index([channel, createdAt])');
    expect(message).toContain('@@index([channel, providerMessageId])');
    expect(message).not.toContain('createdById');
  });

  test('stores a message of a channel once, with its state', () => {
    const message = modelSchema('InboundMessage');

    expect(message).toMatch(/id\s+String\s+@id/);
    expect(message).toContain('@@unique([channel, providerMessageId])');
    expect(message).toMatch(/status\s+\w+\s+@default\(received\)/);
    expect(message).toMatch(/fromAddress\s+String\n/);
    expect(message).toMatch(/fromName\s+String\?/);
    expect(message).toMatch(/subject\s+String\?/);
    expect(message).toMatch(/bodyText\s+String\?/);
    expect(message).toMatch(/bodyHtml\s+String\?/);
    expect(message).toMatch(/recipients\s+Json\?/);
    expect(message).toMatch(/attachments\s+Json\?/);
    expect(message).toMatch(/details\s+Json\?/);
    expect(message).toMatch(/receivedAt\s+DateTime\n/);
    expect(message).toMatch(/processedAt\s+DateTime\?/);
    expect(message).toContain('@@index([status, processedAt])');
    expect(message).toContain('@@index([channel, receivedAt])');
  });

  test('keeps a delivery per listener of a message and a cursor per channel', () => {
    const delivery = modelSchema('InboundMessageDelivery');

    expect(delivery).toContain('@@unique([messageId, listener])');
    expect(delivery).toMatch(/status\s+\w+\s+@default\(pending\)/);
    expect(delivery).toMatch(/attempts\s+Int\s+@default\(0\)/);
    expect(delivery).toMatch(/lastError\s+String\?/);
    expect(delivery).toContain('@@index([status, updatedAt])');
    expect(modelSchema('MessageCursor')).toMatch(/channel\s+String\s+@unique/);
    expect(modelSchema('MessageCursor')).toMatch(/cursor\s+String\n/);
  });

  test.each([
    ['postgresql', '@db.Text'],
    ['mysql', '@db.MediumText'],
    ['sqlserver', '@db.NVarChar(Max)']
  ])(
    'keeps a cursor of any length on %s, without a default',
    (database, nativeType) => {
      configOverrides.DATABASE_TYPE = database;
      try {
        const cursor = new RegExp('model MessageCursor \\{[^}]*\\}')
          .exec(
            buildPrismaSchema(
              Object.fromEntries(context.resource.models),
              'prisma/schema.prisma',
              'prisma/client'
            )
          )![0]
          .split('\n')
          .find((line) => /^\s*cursor\s/.test(line))!
          .trim()
          .replace(/\s+/g, ' ');

        expect(cursor).toBe(`cursor String ${nativeType}`);
      } finally {
        delete configOverrides.DATABASE_TYPE;
      }
    }
  );

  test('records no user creating the records', () => {
    expect(schema).not.toMatch(/createdById/);
  });

  test('keeps the routes of an application from every model', () => {
    const user = { id: 1, roles: [{ name: 'Admin' }] } as unknown as AuthUser;
    const actions: ActionType[] = [
      'find',
      'query',
      'aggregate',
      'create',
      'update',
      'delete'
    ];

    for (const policy of [
      resources.inboundMessagePolicy,
      resources.inboundMessageDeliveryPolicy,
      resources.messageCursorPolicy,
      resources.outboundMessagePolicy
    ]) {
      for (const action of actions) {
        expect(policy.checkAccess(user, undefined, action)).toBe(false);
      }
    }
    expect([...context.resource.policies.keys()].sort()).toEqual([
      'InboundMessage',
      'InboundMessageDelivery',
      'MessageCursor',
      'OutboundMessage'
    ]);
  });

  test('lets the application replace a policy and add the routes of a model', () => {
    const admin = { id: 2, roles: [{ name: 'Admin' }] } as unknown as AuthUser;

    expect(() => createPolicy({ modelName: 'InboundMessage' })).toThrow();

    const policy = createPolicy(
      {
        modelName: 'InboundMessage',
        checkAccess: (user, _resource, action) =>
          ['find', 'query'].includes(action) &&
          !!user?.roles?.some((role) => role.name === 'Admin')
      },
      { override: true }
    );
    createRoutes({ modelName: 'InboundMessage', actions: ['find', 'query'] });

    expect(context.resource.policies.get('InboundMessage')).toBe(policy);
    expect(policy.checkAccess!(admin, {}, 'find')).toBe(true);
    expect(policy.checkAccess!(admin, {}, 'update')).toBe(false);
    expect(context.resource.routes.has('InboundMessage')).toBe(true);
  });
});

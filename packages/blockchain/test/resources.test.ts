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
import { clearBlockchainOverrides } from './fixtures/blockchain-app';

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
    clearBlockchainOverrides();
    // Loaded here for the first time, the models registered into the reset context
    resources = (await manifest.resources!()) as Record<string, any>;
    linkModels();
    const models: Record<string, ResourceModel> = Object.fromEntries(
      context.resource.models
    );
    schema = buildPrismaSchema(models, 'prisma/schema.prisma', 'prisma/client');
  });

  afterEach(() => {
    clearBlockchainOverrides();
  });

  afterAll(() => {
    resetContext();
  });

  const modelSchema = (name: string) =>
    new RegExp(`model ${name} \\{[^}]*\\}`).exec(schema)![0];

  test('declares the models of the transactions and of the events', () => {
    expect([...context.resource.models.keys()].sort()).toEqual([
      'BlockchainCursor',
      'BlockchainEvent',
      'BlockchainTransaction'
    ]);
    expect([...context.resource.services.keys()].sort()).toEqual([
      'BlockchainCursor',
      'BlockchainEvent',
      'BlockchainTransaction'
    ]);
  });

  test('leaves out the models of a feature that is off', async () => {
    const loaded = async (overrides: Record<string, unknown>) => {
      clearBlockchainOverrides();
      Object.assign(configOverrides, overrides);
      return Object.keys((await manifest.resources!()) as object).sort();
    };

    expect(await loaded({})).toEqual([
      'blockchainCursor',
      'blockchainCursorPolicy',
      'blockchainCursorService',
      'blockchainEvent',
      'blockchainEventPolicy',
      'blockchainEventService',
      'blockchainTransaction',
      'blockchainTransactionPolicy',
      'blockchainTransactionService'
    ]);
    expect(await loaded({ BLOCKCHAIN_TRANSACTIONS_ENABLED: false })).toEqual([
      'blockchainCursor',
      'blockchainCursorPolicy',
      'blockchainCursorService',
      'blockchainEvent',
      'blockchainEventPolicy',
      'blockchainEventService'
    ]);
    expect(await loaded({ BLOCKCHAIN_EVENTS_ENABLED: false })).toEqual([
      'blockchainTransaction',
      'blockchainTransactionPolicy',
      'blockchainTransactionService'
    ]);
    expect(
      await loaded({
        BLOCKCHAIN_TRANSACTIONS_ENABLED: false,
        BLOCKCHAIN_EVENTS_ENABLED: false
      })
    ).toEqual([]);
  });

  test('stores the amounts as decimal strings and the blocks as big integers', () => {
    const transaction = modelSchema('BlockchainTransaction');

    expect(transaction).toMatch(/value\s+String\s+@default\("0"\)/);
    expect(transaction).toMatch(/fee\s+String\?/);
    expect(transaction).toMatch(/blockNumber\s+BigInt\?/);
    expect(transaction).toMatch(/id\s+String\s+@id/);
    expect(modelSchema('BlockchainEvent')).toMatch(/blockNumber\s+BigInt\n/);
    expect(modelSchema('BlockchainCursor')).toMatch(/blockNumber\s+BigInt\n/);
    expect(schema).not.toMatch(/(value|fee)\s+(Int|Float|Decimal|BigInt)/);
  });

  test('keeps the state of a transaction and of its event', () => {
    const transaction = modelSchema('BlockchainTransaction');

    expect(transaction).toMatch(/status\s+\w+\s+@default\(pending\)/);
    expect(transaction).toMatch(/notifiedStatus\s+String\?/);
    expect(transaction).toMatch(/notifyAttempts\s+Int\s+@default\(0\)/);
    // Known since the transaction was signed, so never missing
    expect(transaction).toMatch(/hash\s+String\n/);
    expect(transaction).toMatch(/metadata\s+Json\?/);
    expect(transaction).toContain('@@index([network, hash])');
    expect(transaction).toContain('@@index([status, updatedAt])');
    expect(transaction).toContain('@@index([reference])');
  });

  test('keeps an event of a listener and the cursor of a listener once', () => {
    const event = modelSchema('BlockchainEvent');

    expect(event).toContain(
      '@@unique([network, listener, transactionHash, logIndex])'
    );
    expect(event).toMatch(/status\s+\w+\s+@default\(received\)/);
    expect(event).toMatch(/attempts\s+Int\s+@default\(0\)/);
    expect(event).toContain('@@index([status, createdAt])');
    expect(modelSchema('BlockchainCursor')).toContain(
      '@@unique([network, listener])'
    );
  });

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
      resources.blockchainTransactionPolicy,
      resources.blockchainEventPolicy,
      resources.blockchainCursorPolicy
    ]) {
      for (const action of actions) {
        expect(policy.checkAccess(user, undefined, action)).toBe(false);
      }
    }
    expect([...context.resource.policies.keys()].sort()).toEqual([
      'BlockchainCursor',
      'BlockchainEvent',
      'BlockchainTransaction'
    ]);
  });

  test('lets the application replace a policy and add the routes of a model', () => {
    const admin = { id: 2, roles: [{ name: 'Admin' }] } as unknown as AuthUser;

    expect(() =>
      createPolicy({ modelName: 'BlockchainTransaction' })
    ).toThrow();

    const policy = createPolicy(
      {
        modelName: 'BlockchainTransaction',
        checkAccess: (user, _resource, action) =>
          ['find', 'query'].includes(action) &&
          !!user?.roles?.some((role) => role.name === 'Admin')
      },
      { override: true }
    );
    createRoutes({
      modelName: 'BlockchainTransaction',
      actions: ['find', 'query']
    });

    expect(context.resource.policies.get('BlockchainTransaction')).toBe(policy);
    expect(policy.checkAccess!(admin, {}, 'find')).toBe(true);
    expect(policy.checkAccess!(admin, {}, 'update')).toBe(false);
    expect(context.resource.routes.has('BlockchainTransaction')).toBe(true);
  });
});

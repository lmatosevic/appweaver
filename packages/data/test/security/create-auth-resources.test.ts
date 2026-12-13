import { configOverrides, Database, Events } from '@appweaver/common';
import { NodeEvents } from '@appweaver/core/drivers';
import { CacheService, define } from '@appweaver/core';
import { createAuthModel, createAuthService } from '@appweaver/data';
import {
  createDatabaseStub,
  DatabaseStub,
  linkModels,
  resetContext
} from '@appweaver/testing';

describe('createAuthModel', () => {
  afterEach(() => {
    delete configOverrides.SECURITY_OAUTH2_GITHUB_ENABLED;
    delete configOverrides.BLOCKCHAIN_AUTH_ENABLED;
    resetContext();
  });

  test.each(['SECURITY_OAUTH2_GITHUB_ENABLED', 'BLOCKCHAIN_AUTH_ENABLED'])(
    'relates the connected accounts with %s',
    (key) => {
      configOverrides[key] = true;

      const model: any = createAuthModel({ name: 'User' });

      expect(model.config.relations.connectedAccounts).toEqual({
        model: 'ConnectedAccount',
        type: 'oneToMany',
        mappedBy: 'user',
        input: { type: 'none' },
        output: { type: 'none' }
      });
    }
  );

  test('relates no connected accounts without an OAuth2 provider or the wallet sign-in', () => {
    const model: any = createAuthModel({ name: 'User' });

    expect(model.config.relations).not.toHaveProperty('connectedAccounts');
  });

  test('adds an optional E.164 phone the resource routes never write', () => {
    const model: any = createAuthModel({ name: 'User' });

    expect(model.config.scalars.phone).toEqual({
      type: 'string',
      required: false,
      maxLength: 16,
      pattern: '^\\+[1-9]\\d{6,14}$'
    });
    expect(model.config.create.omit).toContain('phone');
    expect(model.config.update.omit).toContain('phone');
  });

  test('overrides only the hidden, redact, example, lengths and pattern of a configured email', () => {
    const model: any = createAuthModel({
      name: 'User',
      scalars: {
        email: {
          type: 'string',
          required: false,
          unique: false,
          hidden: true,
          redact: true,
          minLength: 6,
          maxLength: 120,
          format: 'uri',
          pattern: '^[^@]+@acme\\.com$',
          default: 'nobody@acme.com',
          example: 'user@acme.com'
        }
      }
    });

    expect(model.config.scalars.email).toEqual({
      type: 'string',
      unique: true,
      hidden: true,
      redact: true,
      minLength: 6,
      maxLength: 120,
      format: 'email',
      pattern: '^[^@]+@acme\\.com$',
      example: 'user@acme.com'
    });
  });

  test('replaces a configured email of another type', () => {
    const model: any = createAuthModel({
      name: 'User',
      scalars: { email: { type: 'int', unique: false } }
    });

    expect(model.config.scalars.email).toEqual({
      type: 'string',
      unique: true,
      maxLength: 255,
      format: 'email'
    });
  });

  test('overrides only the unique, hidden, redact and example of a configured phone', () => {
    const model: any = createAuthModel({
      name: 'User',
      scalars: {
        phone: {
          type: 'string',
          required: true,
          unique: true,
          hidden: true,
          redact: true,
          maxLength: 32,
          pattern: '^\\d+$',
          example: '+15035550123'
        }
      }
    });

    expect(model.config.scalars.phone).toEqual({
      type: 'string',
      required: false,
      unique: true,
      hidden: true,
      redact: true,
      maxLength: 16,
      pattern: '^\\+[1-9]\\d{6,14}$',
      example: '+15035550123'
    });
    expect(model.config.update.omit).toContain('phone');
  });

  test('replaces a configured phone of another type', () => {
    const model: any = createAuthModel({
      name: 'User',
      scalars: { phone: { type: 'int', unique: true } }
    });

    expect(model.config.scalars.phone).toEqual({
      type: 'string',
      required: false,
      maxLength: 16,
      pattern: '^\\+[1-9]\\d{6,14}$'
    });
  });
});

describe('createAuthService', () => {
  let db: DatabaseStub;
  let config: any;

  beforeEach(() => {
    resetContext();
    db = createDatabaseStub(['User']);
    define(db.database, Database as any);
    define({ invalidateCache: jest.fn() }, CacheService);
    define(new NodeEvents(), Events as any);
    createAuthModel({ name: 'User' });
    linkModels();
    config = { modelName: 'User' };
    createAuthService(config);
    db.setResult('User', 'findUnique', { email: 'Alice@example.com' });
  });

  afterAll(() => {
    resetContext();
  });

  test('marks a changed email as not verified', async () => {
    const data: any = { email: 'mallory@example.com' };

    await config.beforeUpdate(1, data);

    expect(data.verifiedEmail).toBe(false);
    expect(db.lastQuery('findUnique').args).toEqual({
      where: { id: 1 },
      select: { email: true }
    });
  });

  test('keeps the verification of the same email, in any letter case', async () => {
    const data: any = { email: 'alice@EXAMPLE.com', name: 'Alice' };

    await config.beforeUpdate(1, data);

    expect(data.verifiedEmail).toBeUndefined();
  });

  test('keeps the verification a write sets itself, and reads nothing without an email', async () => {
    const verified: any = { email: 'new@example.com', verifiedEmail: true };
    await config.beforeUpdate(1, verified);
    await config.beforeUpdate(1, { name: 'Alice' });

    expect(verified.verifiedEmail).toBe(true);
    expect(db.queries.filter((query) => query.method === 'findUnique')).toEqual(
      []
    );
  });
});

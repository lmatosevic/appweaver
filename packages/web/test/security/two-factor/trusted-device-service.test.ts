import { configOverrides, Events } from '@appweaver/common';
import { define } from '@appweaver/core';
import { context } from '@appweaver/core/internal';
import { NodeEvents } from '@appweaver/core/drivers';
import { resetContext } from '@appweaver/testing';
import { TrustedDeviceService } from '../../../security/two-factor/trusted-device-service';

jest.mock('@appweaver/data', () => ({
  ...jest.requireActual('@appweaver/data'),
  resourceAuthService: () => ({ modelName: 'User' })
}));

type Row = Record<string, any>;

/** The client of the TrustedDevice model, in memory. */
function createClient() {
  const rows: Row[] = [];
  let nextId = 1;
  const matches = (row: Row, where: Row = {}) =>
    Object.entries(where).every(([key, value]) => {
      if (value && typeof value === 'object' && !(value instanceof Date)) {
        if ('in' in value) return value.in.includes(row[key]);
        if ('gt' in value) return row[key] > value.gt;
      }
      return row[key] === value;
    });
  return {
    rows,
    create: jest.fn(async ({ data }: Row) => {
      const row = {
        id: nextId++,
        createdAt: new Date(Date.now() + nextId),
        lastUsedAt: null,
        ...data
      };
      rows.push(row);
      return row;
    }),
    findFirst: jest.fn(
      async ({ where }: Row) => rows.find((row) => matches(row, where)) ?? null
    ),
    findMany: jest.fn(async ({ where }: Row) =>
      rows
        .filter((row) => matches(row, where))
        .sort((a, b) => b.createdAt - a.createdAt || b.id - a.id)
    ),
    update: jest.fn(async ({ where, data }: Row) => {
      const row = rows.find((candidate) => candidate.id === where.id)!;
      return Object.assign(row, data);
    }),
    updateMany: jest.fn(async ({ where, data }: Row) => {
      const updated = rows.filter((row) => matches(row, where));
      for (const row of updated) Object.assign(row, data);
      return { count: updated.length };
    }),
    deleteMany: jest.fn(async ({ where }: Row) => {
      const removed = rows.filter((row) => matches(row, where));
      for (const row of removed) rows.splice(rows.indexOf(row), 1);
      return { count: removed.length };
    })
  };
}

describe('TrustedDeviceService', () => {
  const user = { id: 1, email: 'user@test.com', enabled: true } as any;
  let client: ReturnType<typeof createClient>;
  let events: NodeEvents;
  let service: TrustedDeviceService;

  beforeEach(() => {
    resetContext();
    configOverrides.SECURITY_ACCOUNT_TWO_FACTOR_REMEMBER_DEVICE_ENABLED = true;
    client = createClient();
    context.resource.services.set('TrustedDevice', {
      client,
      modelName: 'TrustedDevice'
    } as any);
    events = new NodeEvents();
    define(events, Events as any);
    service = new TrustedDeviceService();
  });

  afterEach(() => {
    for (const key of Object.keys(configOverrides)) {
      if (key.startsWith('SECURITY_ACCOUNT_TWO_FACTOR_REMEMBER_DEVICE')) {
        delete configOverrides[key];
      }
    }
  });

  afterAll(() => resetContext());

  test('is enabled with its config and the TrustedDevice model', () => {
    expect(service.enabled()).toBe(true);
    configOverrides.SECURITY_ACCOUNT_TWO_FACTOR_REMEMBER_DEVICE_ENABLED = false;
    expect(service.enabled()).toBe(false);
  });

  test('trusts a device, storing only the hash of its token', async () => {
    const { deviceToken, deviceTokenExpiresIn } = await service.trust(
      user,
      'Firefox'
    );

    expect(deviceToken).toMatch(/^[\w-]{43}$/);
    expect(deviceTokenExpiresIn).toBe(30 * 86_400);
    expect(client.rows[0]).toMatchObject({ userId: 1, label: 'Firefox' });
    expect(client.rows[0].tokenHash).toHaveLength(64);
    expect(client.rows[0].tokenHash).not.toContain(deviceToken);
  });

  test('forgets the oldest devices beyond maxDevices', async () => {
    configOverrides.SECURITY_ACCOUNT_TWO_FACTOR_REMEMBER_DEVICE_MAX_DEVICES = 2;
    await service.trust(user, 'a');
    await service.trust(user, 'b');
    await service.trust(user, 'c');

    expect(client.rows.map((row) => row.label).sort()).toEqual(['b', 'c']);
  });

  test('rotates the token of a device it skips 2FA for', async () => {
    const { deviceToken } = await service.trust(user, 'Firefox');

    const used = await service.use(user, deviceToken);

    expect(used?.deviceToken).toBeDefined();
    expect(used?.deviceToken).not.toBe(deviceToken);
    expect(client.rows).toHaveLength(1);
    expect(client.rows[0].label).toBe('Firefox');
    expect(client.rows[0].lastUsedAt).toBeInstanceOf(Date);
    // The replaced token no longer skips 2FA
    expect(await service.use(user, deviceToken)).toBeNull();
    expect(await service.use(user, used!.deviceToken!)).not.toBeNull();
  });

  test('keeps the expiration of a device when rotating its token', async () => {
    const { deviceToken } = await service.trust(user);
    const expiresAt = new Date(Date.now() + 3_600_000);
    client.rows[0].expiresAt = expiresAt;

    const used = await service.use(user, deviceToken, 'Chrome');

    expect(client.rows[0].expiresAt).toBe(expiresAt);
    expect(client.rows[0].label).toBe('Chrome');
    expect(used?.deviceTokenExpiresIn).toBeGreaterThan(3590);
    expect(used?.deviceTokenExpiresIn).toBeLessThanOrEqual(3600);
  });

  test('rotates a token once for concurrent uses', async () => {
    const { deviceToken } = await service.trust(user);

    const results = await Promise.all([
      service.use(user, deviceToken),
      service.use(user, deviceToken)
    ]);

    expect(results.filter((result) => result !== null)).toHaveLength(1);
  });

  test('keeps the token without rotate, recording its use', async () => {
    configOverrides.SECURITY_ACCOUNT_TWO_FACTOR_REMEMBER_DEVICE_ROTATE = false;
    const { deviceToken } = await service.trust(user);

    expect(await service.use(user, deviceToken)).toEqual({});
    expect(client.rows[0].lastUsedAt).toBeInstanceOf(Date);
    expect(await service.use(user, deviceToken)).toEqual({});
  });

  test.each([
    ['an unknown token', async () => 'unknown'],
    [
      'the token of another user',
      async (s: TrustedDeviceService) =>
        (await s.trust({ ...user, id: 2 })).deviceToken
    ],
    [
      'an expired token',
      async (s: TrustedDeviceService) => {
        const { deviceToken } = await s.trust(user);
        client.rows[0].expiresAt = new Date(Date.now() - 1000);
        return deviceToken;
      }
    ]
  ])('ignores %s', async (_, token) => {
    expect(await service.use(user, await token(service))).toBeNull();
  });

  test('keeps a device trusted after its user logged out', async () => {
    const { deviceToken } = await service.trust(user);

    const loggedOut = { ...user, logoutAt: new Date(Date.now() + 60_000) };
    expect(await service.use(loggedOut, deviceToken)).not.toBeNull();
    expect(await service.list(loggedOut)).toHaveLength(1);
  });

  test('ignores a token while disabled', async () => {
    const { deviceToken } = await service.trust(user);
    configOverrides.SECURITY_ACCOUNT_TWO_FACTOR_REMEMBER_DEVICE_ENABLED = false;

    expect(await service.use(user, deviceToken)).toBeNull();
  });

  test('lists, forgets one and forgets every device of a user', async () => {
    await service.trust(user, 'a');
    await service.trust(user, 'b');
    await service.trust({ ...user, id: 2 }, 'other');

    const listed = await service.list(user);
    expect(listed.map((device) => device.label)).toEqual(['b', 'a']);
    expect(Object.keys(listed[0]).sort()).toEqual([
      'createdAt',
      'expiresAt',
      'id',
      'label',
      'lastUsedAt'
    ]);

    expect(await service.forget(user, String(listed[0].id))).toBe(true);
    expect(await service.forget(user, client.rows[1].id)).toBe(false);
    expect(await service.forgetAll(1)).toBe(1);
    expect(client.rows.map((row) => row.label)).toEqual(['other']);
  });

  test('forgets the devices of a user once disabled', async () => {
    await service.trust(user);
    service.watchUsers();
    service.watchUsers();

    events.emitResourceEvent('User', 'update', {
      previous: user,
      current: { ...user, enabled: false }
    });
    await new Promise((resolve) => setImmediate(resolve));

    expect(client.rows).toHaveLength(0);
  });

  test('does nothing without the TrustedDevice model', async () => {
    resetContext();
    const missing = new TrustedDeviceService();

    expect(missing.enabled()).toBe(false);
    expect(await missing.list(user)).toEqual([]);
    expect(await missing.forget(user, 1)).toBe(false);
    expect(await missing.forgetAll(1)).toBe(0);
    expect(missing.watchUsers()).toBeUndefined();
  });
});

import { TwoFactorClient } from '../../../clients/modules/two-factor-client';
import { createStubClient } from '../../fixtures/stub-client';

describe('two-factor-client', () => {
  const createTwoFactor = (data?: any) => {
    const stub = createStubClient({ data });
    return {
      stub,
      twoFactor: new TwoFactorClient<any>(
        stub.client,
        '/auth/account/two-factor'
      )
    };
  };

  describe('challenge', () => {
    test('posts the method of the challenge', async () => {
      const { stub, twoFactor } = createTwoFactor({ challengeId: 'challenge' });

      await expect(twoFactor.challenge({ method: 'Sms' })).resolves.toEqual({
        challengeId: 'challenge'
      });

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/auth/account/two-factor/challenge',
        params: { body: { method: 'Sms' } }
      });
    });

    test('posts an empty body for the default method', async () => {
      const { stub, twoFactor } = createTwoFactor();

      await twoFactor.challenge();

      expect(stub.lastCall().params.body).toEqual({});
    });
  });

  describe('verify', () => {
    test('posts the code of the challenge', async () => {
      const { stub, twoFactor } = createTwoFactor();

      await twoFactor.verify({ challengeId: 'challenge', code: '123456' });

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/auth/account/two-factor/verify',
        params: { body: { challengeId: 'challenge', code: '123456' } }
      });
    });
  });

  describe('listMethods', () => {
    test('gets the methods', async () => {
      const { stub, twoFactor } = createTwoFactor({ enabled: ['Totp'] });

      await expect(twoFactor.listMethods()).resolves.toEqual({
        enabled: ['Totp']
      });
      expect(stub.lastCall()).toMatchObject({
        method: 'get',
        path: '/auth/account/two-factor/methods'
      });
    });
  });

  describe('enableMethod', () => {
    test('posts the method to enable', async () => {
      const { stub, twoFactor } = createTwoFactor();

      await twoFactor.enableMethod({ method: 'Email' });

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/auth/account/two-factor/methods',
        params: { body: { method: 'Email' } }
      });
    });
  });

  describe('orderMethods', () => {
    test('puts the new order', async () => {
      const { stub, twoFactor } = createTwoFactor();

      await twoFactor.orderMethods({ methods: ['Sms', 'Email'] });

      expect(stub.lastCall()).toMatchObject({
        method: 'put',
        path: '/auth/account/two-factor/methods/order',
        params: { body: { methods: ['Sms', 'Email'] } }
      });
    });
  });

  describe('disableMethod', () => {
    test('deletes the method with the password', async () => {
      const { stub, twoFactor } = createTwoFactor();

      await twoFactor.disableMethod('Totp', { password: 'secret' });

      expect(stub.lastCall()).toMatchObject({
        method: 'delete',
        path: '/auth/account/two-factor/methods/{method}',
        params: {
          body: { password: 'secret' },
          params: { path: { method: 'Totp' } }
        }
      });
    });

    test('deletes the method of a user without a password', async () => {
      const { stub, twoFactor } = createTwoFactor();

      await twoFactor.disableMethod('Email');

      expect(stub.lastCall().params.body).toEqual({});
    });
  });

  describe('trusted devices', () => {
    test('lists, forgets one and forgets every device', async () => {
      const { stub, twoFactor } = createTwoFactor({ devices: [] });

      await expect(twoFactor.listDevices()).resolves.toEqual({ devices: [] });
      expect(stub.lastCall()).toMatchObject({
        method: 'get',
        path: '/auth/account/two-factor/devices'
      });

      await twoFactor.forgetDevice(3);
      expect(stub.lastCall()).toMatchObject({
        method: 'delete',
        path: '/auth/account/two-factor/devices/{id}',
        params: { params: { path: { id: 3 } } }
      });

      await twoFactor.forgetAllDevices();
      expect(stub.lastCall()).toMatchObject({
        method: 'delete',
        path: '/auth/account/two-factor/devices'
      });
    });
  });

  describe('setupTotp', () => {
    test('posts to the TOTP setup path', async () => {
      const { stub, twoFactor } = createTwoFactor({ secret: 'ABC' });

      await expect(twoFactor.setupTotp()).resolves.toEqual({ secret: 'ABC' });
      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/auth/account/two-factor/totp/setup'
      });
    });
  });

  describe('confirmTotp', () => {
    test('posts the code of the authenticator app', async () => {
      const { stub, twoFactor } = createTwoFactor();

      await twoFactor.confirmTotp({ code: '123456' });

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/auth/account/two-factor/totp/confirm',
        params: { body: { code: '123456' } }
      });
    });
  });

  describe('generateRecoveryCodes', () => {
    test('posts the password to the recovery codes path', async () => {
      const { stub, twoFactor } = createTwoFactor({ codes: ['A'] });

      await expect(
        twoFactor.generateRecoveryCodes({ password: 'secret' })
      ).resolves.toEqual({ codes: ['A'] });
      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/auth/account/two-factor/recovery-codes',
        params: { body: { password: 'secret' } }
      });
    });

    test('posts an empty body for a user without a password', async () => {
      const { stub, twoFactor } = createTwoFactor();

      await twoFactor.generateRecoveryCodes();

      expect(stub.lastCall().params.body).toEqual({});
    });
  });

  describe('raw', () => {
    test('resolves the data and the response of an operation', async () => {
      const stub = createStubClient({ data: [{ method: 'totp' }] });
      const twoFactor = new TwoFactorClient<any>(
        stub.client,
        '/auth/account/two-factor'
      );

      const { data, response } = await twoFactor.raw.listMethods();

      expect(data).toEqual([{ method: 'totp' }]);
      expect(response.status).toBe(200);
      expect(stub.lastCall()).toMatchObject({
        method: 'get',
        path: '/auth/account/two-factor/methods'
      });
    });
  });
});

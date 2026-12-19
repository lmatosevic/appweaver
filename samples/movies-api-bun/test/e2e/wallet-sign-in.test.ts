import { beforeAll, describe, expect, test } from 'bun:test';
import { mockAddress, mockSignature } from '@appweaver/blockchain';
import { Application } from '@appweaver/core';
import { testApp } from './support/app';
import {
  account,
  createRoles,
  movie,
  PASSWORD,
  request,
  signIn
} from './support/fixtures';

type Auth = Record<string, string>;

/**
 * The sign-in with a wallet (EIP-4361) of `@appweaver/blockchain`, on its
 * `mock` network: the wallet of a test is an address of `mockAddress`, signing
 * with `mockSignature`. A new wallet signs up as a member, a member with a
 * password links one.
 */
describe('Wallet sign-in', () => {
  let app: Application;

  /** Sends a request to a route of the authentication, outside of `/api`. */
  const auth = async (
    method: 'GET' | 'POST',
    url: string,
    options: { headers?: Auth; payload?: object } = {}
  ) => {
    const response = await app.server.inject({
      method,
      url: `/auth${url}`,
      headers: options.headers,
      payload: options.payload
    });
    return { status: response.statusCode, body: response.json() };
  };

  /** Asks for the message of a challenge, and signs it as the wallet does. */
  const sign = async (address: string, link?: Auth) => {
    const { body } = await auth(
      'POST',
      link ? '/wallet/link/challenge' : '/wallet/challenge',
      { headers: link, payload: { address } }
    );
    return {
      message: body.message as string,
      signature: mockSignature(address, body.message)
    };
  };

  const login = async (address: string) =>
    auth('POST', '/wallet/login', { payload: await sign(address) });

  const bearer = (accessToken: string): Auth => ({
    authorization: `Bearer ${accessToken}`
  });

  beforeAll(async () => {
    app = await testApp();
    await createRoles();
  }, 30_000);

  test('signs a new wallet up as a member', async () => {
    const wallet = mockAddress('wallet of Wanda');
    const watched = await movie('Wallet Arrival');

    const { status, body } = await login(wallet);
    const me = await auth('GET', '/me', { headers: bearer(body.accessToken) });
    const added = await request(app, 'POST', '/watchlist', {
      auth: bearer(body.accessToken),
      payload: { movie: watched.id }
    });

    expect(status).toBe(200);
    expect(body.refreshToken).toBeString();
    // The address shortened, in place of the name a wallet does not have
    expect(me.body.displayName).toBe(
      `${wallet.slice(0, 6)}…${wallet.slice(-4)}`
    );
    expect(me.body.roles.map((role: any) => role.name)).toEqual(['Member']);
    expect(added.status).toBe(201);
  });

  test('signs the wallet in again as the same member', async () => {
    const wallet = mockAddress('wallet of Walt');

    const first = await login(wallet);
    const second = await login(wallet);
    const users = await Promise.all(
      [first, second].map(({ body }) =>
        auth('GET', '/me', { headers: bearer(body.accessToken) })
      )
    );

    expect(second.status).toBe(200);
    expect(users[1].body.id).toBe(users[0].body.id);
  });

  test('links a wallet to a member, confirmed by the password', async () => {
    const wallet = mockAddress('wallet of Wes');
    const member = await account('Wes');
    const session = await signIn(app, member);

    const unconfirmed = await auth('POST', '/wallet/link', {
      headers: session,
      payload: await sign(wallet, session)
    });
    const linked = await auth('POST', '/wallet/link', {
      headers: session,
      payload: { ...(await sign(wallet, session)), password: PASSWORD }
    });
    const wallets = await auth('GET', '/wallet', { headers: session });
    const signedIn = await login(wallet);
    const me = await auth('GET', '/me', {
      headers: bearer(signedIn.body.accessToken)
    });

    expect(unconfirmed.status).toBe(401);
    expect(unconfirmed.body.code).toBe('AUTH_PASSWORD_REQUIRED');
    expect(linked.status).toBe(200);
    expect(wallets.body.map((entry: any) => entry.address)).toEqual([
      linked.body.address
    ]);
    // The account of the member, not a new one of the wallet
    expect(me.body.id).toBe(member.id);
    expect(me.body.displayName).toBe('Wes');
  });

  test('refuses the signature of another wallet, and a message used twice', async () => {
    const wallet = mockAddress('wallet of Wren');
    const forged = await sign(wallet);
    const signed = await sign(wallet);

    const other = await auth('POST', '/wallet/login', {
      payload: {
        message: forged.message,
        signature: mockSignature(mockAddress('a thief'), forged.message)
      }
    });
    const once = await auth('POST', '/wallet/login', { payload: signed });
    const twice = await auth('POST', '/wallet/login', { payload: signed });

    expect(other.status).toBe(401);
    expect(other.body.code).toBe('BLOCKCHAIN_SIGNATURE_INVALID');
    expect(once.status).toBe(200);
    expect(twice.status).toBe(401);
    expect(twice.body.code).toBe('BLOCKCHAIN_SIGNATURE_INVALID');
  });
});

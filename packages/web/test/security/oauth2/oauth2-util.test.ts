import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { OAuth2Error } from '@appweaver/common';
import {
  decodeJwtPayload,
  fetchUserInfo,
  publicAddressLookup,
  publicHttpsUrl,
  requireEmail,
  splitFullName
} from '../../../security/oauth2/oauth2-util';

type Oauth2Util = typeof import('../../../security/oauth2/oauth2-util');

const { privateKey: applePrivateKey } = crypto.generateKeyPairSync('ec', {
  namedCurve: 'prime256v1',
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' }
});

const originalEnv = { ...process.env };

/** Loads a fresh copy of the module with the given configuration applied to the environment. */
const loadUtil = async (env: Record<string, string>): Promise<Oauth2Util> => {
  Object.assign(process.env, env);
  jest.resetModules();

  return import('../../../security/oauth2/oauth2-util');
};

const restoreEnv = () => {
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) {
      delete process.env[key];
    }
  }
  Object.assign(process.env, originalEnv);
  jest.resetModules();
};

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  });

const decodeSegment = (segment: string) =>
  JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));

describe('fetchUserInfo', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('should send the access token as a bearer credential', async () => {
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse({ id: '42' }));

    const data = await fetchUserInfo<{ id: string }>(
      'Example',
      'https://example.com/me',
      'token-value',
      { accept: 'application/vnd.example+json' }
    );

    expect(data).toEqual({ id: '42' });
    expect(fetchMock).toHaveBeenCalledWith('https://example.com/me', {
      method: 'GET',
      headers: {
        authorization: 'Bearer token-value',
        accept: 'application/vnd.example+json'
      }
    });
  });

  test('should throw an OAuth2Error when the provider responds with an error', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse({ message: 'nope' }, 401));

    await expect(
      fetchUserInfo('Example', 'https://example.com/me', 'token-value')
    ).rejects.toThrow(OAuth2Error);
  });
});

describe('fetchAvatarFile', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    restoreEnv();
  });

  test('should return undefined when avatar fetching is disabled', async () => {
    const { fetchAvatarFile } = await loadUtil({
      SECURITY_OAUTH2_FETCH_AVATAR_ENABLED: 'false'
    });
    const fetchMock = jest.spyOn(globalThis, 'fetch');

    await expect(
      fetchAvatarFile('https://example.com/photo', '42')
    ).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('should not fetch on Bun, which cannot pin the checked address', async () => {
    const { fetchAvatarFile } = await loadUtil({
      SECURITY_OAUTH2_FETCH_AVATAR_ENABLED: 'true'
    });
    const fetchMock = jest.spyOn(globalThis, 'fetch');
    Object.defineProperty(process.versions, 'bun', {
      value: '1.3.0',
      configurable: true
    });

    try {
      await expect(
        fetchAvatarFile('https://example.com/photo', '42')
      ).resolves.toBeUndefined();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      delete (process.versions as Record<string, string | undefined>).bun;
    }
  });

  test('should return undefined when the provider reported no avatar URL', async () => {
    const { fetchAvatarFile } = await loadUtil({
      SECURITY_OAUTH2_FETCH_AVATAR_ENABLED: 'true'
    });
    const fetchMock = jest.spyOn(globalThis, 'fetch');

    await expect(fetchAvatarFile(undefined, '42')).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Public avatar URLs, such as the one Google reports, must not carry the access token
  test('should download a public avatar without an authorization header', async () => {
    const { fetchAvatarFile } = await loadUtil({
      SECURITY_OAUTH2_FETCH_AVATAR_ENABLED: 'true'
    });
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(Buffer.from('image-bytes'), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' }
      })
    );

    await expect(
      fetchAvatarFile('https://lh3.googleusercontent.com/a/photo=s96-c', '42')
    ).resolves.toEqual({
      name: 'avatar-42.jpeg',
      mimeType: 'image/jpeg',
      size: 11,
      data: Buffer.from('image-bytes')
    });
    expect(fetchMock).toHaveBeenCalledWith(
      new URL('https://lh3.googleusercontent.com/a/photo=s96-c'),
      expect.objectContaining({
        method: 'GET',
        headers: {},
        redirect: 'manual'
      })
    );
  });

  test('should download the avatar with the access token when one is given', async () => {
    const { fetchAvatarFile } = await loadUtil({
      SECURITY_OAUTH2_FETCH_AVATAR_ENABLED: 'true'
    });
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(Buffer.from('image-bytes'), {
        status: 200,
        headers: { 'content-type': 'image/png' }
      })
    );

    await expect(
      fetchAvatarFile('https://example.com/photo', '42', 'token-value')
    ).resolves.toEqual({
      name: 'avatar-42.png',
      mimeType: 'image/png',
      size: 11,
      data: Buffer.from('image-bytes')
    });
    expect(fetchMock).toHaveBeenCalledWith(
      new URL('https://example.com/photo'),
      expect.objectContaining({
        headers: { authorization: 'Bearer token-value' }
      })
    );
  });

  test('should return undefined when the provider answers with an error status', async () => {
    const { fetchAvatarFile } = await loadUtil({
      SECURITY_OAUTH2_FETCH_AVATAR_ENABLED: 'true'
    });
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('', { status: 404 }));

    await expect(
      fetchAvatarFile('https://example.com/photo', '42')
    ).resolves.toBeUndefined();
  });

  test.each([
    ['plain HTTP', 'http://example.com/photo'],
    ['a local host', 'https://localhost/photo'],
    ['a loopback address', 'https://127.0.0.1/photo'],
    ['the cloud metadata address', 'https://169.254.169.254/latest/meta-data'],
    ['a private network address', 'https://10.0.0.7/photo'],
    ['an IPv6 loopback address', 'https://[::1]/photo'],
    ['an IPv4 mapped private address', 'https://[::ffff:192.168.1.1]/photo'],
    ['an unparsable URL', 'not a url']
  ])('should never fetch %s', async (_, url) => {
    const { fetchAvatarFile } = await loadUtil({
      SECURITY_OAUTH2_FETCH_AVATAR_ENABLED: 'true'
    });
    const fetchMock = jest.spyOn(globalThis, 'fetch');

    await expect(fetchAvatarFile(url, '42')).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('should follow a redirect to a public URL, without the access token', async () => {
    const { fetchAvatarFile } = await loadUtil({
      SECURITY_OAUTH2_FETCH_AVATAR_ENABLED: 'true'
    });
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: 'https://cdn.example.com/photo.png' }
        })
      )
      .mockResolvedValueOnce(
        new Response(Buffer.from('png'), {
          status: 200,
          headers: { 'content-type': 'image/png' }
        })
      );

    await expect(
      fetchAvatarFile('https://example.com/photo', '42', 'token-value')
    ).resolves.toMatchObject({ name: 'avatar-42.png', size: 3 });
    expect(fetchMock).toHaveBeenLastCalledWith(
      new URL('https://cdn.example.com/photo.png'),
      expect.objectContaining({ headers: {} })
    );
  });

  test('should not follow a redirect to a private address', async () => {
    const { fetchAvatarFile } = await loadUtil({
      SECURITY_OAUTH2_FETCH_AVATAR_ENABLED: 'true'
    });
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: 'https://169.254.169.254/latest/meta-data' }
      })
    );

    await expect(
      fetchAvatarFile('https://example.com/photo', '42')
    ).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('should stop after three redirects', async () => {
    const { fetchAvatarFile } = await loadUtil({
      SECURITY_OAUTH2_FETCH_AVATAR_ENABLED: 'true'
    });
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://example.com/again' }
        })
    );

    await expect(
      fetchAvatarFile('https://example.com/photo', '42')
    ).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  test('should refuse a response that is not a raster image', async () => {
    const { fetchAvatarFile } = await loadUtil({
      SECURITY_OAUTH2_FETCH_AVATAR_ENABLED: 'true'
    });
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<svg onload="alert(1)"/>', {
        status: 200,
        headers: { 'content-type': 'image/svg+xml' }
      })
    );

    await expect(
      fetchAvatarFile('https://example.com/photo', '42')
    ).resolves.toBeUndefined();
  });

  test('should refuse an image larger than 5 MB', async () => {
    const { fetchAvatarFile } = await loadUtil({
      SECURITY_OAUTH2_FETCH_AVATAR_ENABLED: 'true'
    });
    jest.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(Buffer.alloc(5 * 1024 * 1024 + 1), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' }
        })
    );

    await expect(
      fetchAvatarFile('https://example.com/photo', '42')
    ).resolves.toBeUndefined();
  });

  test('should refuse an image declaring a length over 5 MB without reading it', async () => {
    const { fetchAvatarFile } = await loadUtil({
      SECURITY_OAUTH2_FETCH_AVATAR_ENABLED: 'true'
    });
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(Buffer.from('jpg'), {
        status: 200,
        headers: {
          'content-type': 'image/jpeg',
          'content-length': String(6 * 1024 * 1024)
        }
      })
    );

    await expect(
      fetchAvatarFile('https://example.com/photo', '42')
    ).resolves.toBeUndefined();
  });

  test('should return undefined when the download fails', async () => {
    const { fetchAvatarFile } = await loadUtil({
      SECURITY_OAUTH2_FETCH_AVATAR_ENABLED: 'true'
    });
    jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('connection reset'));

    await expect(
      fetchAvatarFile('https://example.com/photo', '42', 'token')
    ).resolves.toBeUndefined();
  });
});

describe('splitFullName', () => {
  test('should split a two part name', () => {
    expect(splitFullName('Ada Lovelace')).toEqual({
      firstName: 'Ada',
      lastName: 'Lovelace'
    });
  });

  test('should keep multipart surnames intact', () => {
    expect(splitFullName('Ana Maria da Silva')).toEqual({
      firstName: 'Ana',
      lastName: 'Maria da Silva'
    });
  });

  test('should return empty parts for a missing name', () => {
    expect(splitFullName()).toEqual({ firstName: '', lastName: '' });
    expect(splitFullName('   ')).toEqual({ firstName: '', lastName: '' });
  });
});

describe('requireEmail', () => {
  test('should return the email address when present', () => {
    expect(requireEmail('Example', 'ada@example.com')).toBe('ada@example.com');
  });

  test('should throw a 403 when the provider returned no email', () => {
    expect(() => requireEmail('Example')).toThrow(
      'Example account has no email address available'
    );
  });
});

describe('decodeJwtPayload', () => {
  test('should decode the payload segment', () => {
    const payload = Buffer.from(
      JSON.stringify({ sub: '001', email: 'ada@privaterelay.appleid.com' })
    ).toString('base64url');

    expect(decodeJwtPayload('Apple', `header.${payload}.signature`)).toEqual({
      sub: '001',
      email: 'ada@privaterelay.appleid.com'
    });
  });

  test('should throw when the token is missing', () => {
    expect(() => decodeJwtPayload('Apple')).toThrow(
      'Apple identity token is missing'
    );
  });

  test('should throw when the payload is not valid JSON', () => {
    const payload = Buffer.from('not-json').toString('base64url');

    expect(() => decodeJwtPayload('Apple', `header.${payload}.sig`)).toThrow(
      'Apple identity token is malformed'
    );
  });
});

describe('createAppleClientSecret', () => {
  const signingEnv = {
    SECURITY_OAUTH2_APPLE_CLIENT_ID: 'com.example.service',
    SECURITY_OAUTH2_APPLE_TEAM_ID: 'A1B2C3D4E5',
    SECURITY_OAUTH2_APPLE_KEY_ID: 'F6G7H8I9J0'
  };

  afterEach(restoreEnv);

  test('should use a literally configured client secret as-is', async () => {
    const { createAppleClientSecret } = await loadUtil({
      SECURITY_OAUTH2_APPLE_CLIENT_SECRET: 'preexisting.jwt'
    });

    expect(createAppleClientSecret()).toBe('preexisting.jwt');
  });

  test('should sign an ES256 token from the inline private key', async () => {
    const { createAppleClientSecret } = await loadUtil({
      ...signingEnv,
      // Environment variables cannot hold real newlines, so the key arrives escaped.
      SECURITY_OAUTH2_APPLE_PRIVATE_KEY: applePrivateKey.replace(/\n/g, '\\n')
    });

    const [header, payload, signature] = createAppleClientSecret().split('.');

    expect(decodeSegment(header)).toEqual({
      alg: 'ES256',
      kid: 'F6G7H8I9J0',
      typ: 'JWT'
    });

    const claims = decodeSegment(payload);
    expect(claims).toMatchObject({
      iss: 'A1B2C3D4E5',
      aud: 'https://appleid.apple.com',
      sub: 'com.example.service'
    });
    expect(claims.exp - claims.iat).toBe(15552000);

    // A JOSE ES256 signature is the raw 64 byte R||S pair, not a DER structure.
    expect(Buffer.from(signature, 'base64url')).toHaveLength(64);
  });

  test('should read the private key from the configured path', async () => {
    const keyPath = path.join(os.tmpdir(), `appweaver-apple-${Date.now()}.p8`);
    fs.writeFileSync(keyPath, applePrivateKey);

    try {
      const { createAppleClientSecret } = await loadUtil({
        ...signingEnv,
        SECURITY_OAUTH2_APPLE_PRIVATE_KEY_PATH: keyPath,
        SECURITY_OAUTH2_APPLE_CLIENT_SECRET_EXPIRES_IN: '1h'
      });

      const [, payload] = createAppleClientSecret().split('.');
      const claims = decodeSegment(payload);

      expect(claims.exp - claims.iat).toBe(3600);
    } finally {
      fs.rmSync(keyPath, { force: true });
    }
  });

  test('should throw when neither a secret nor a signing key is configured', async () => {
    const { createAppleClientSecret } = await loadUtil(signingEnv);

    expect(createAppleClientSecret).toThrow('Apple OAuth2 requires');
  });
});

describe('publicHttpsUrl', () => {
  test.each([
    '0.1.2.3',
    '100.64.0.1',
    '192.0.0.8',
    '192.0.2.1',
    '198.18.0.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '240.0.0.1',
    '255.255.255.255',
    '[::ffff:10.0.0.1]',
    '[::ffff:a00:1]',
    '[::127.0.0.1]',
    '[64:ff9b::a9fe:a9fe]',
    '[64:ff9b:1::1]',
    '[2002:7f00:1::]',
    '[2001::1]',
    '[2001:db8::1]',
    '[fec0::1]',
    '[ff02::1]',
    '[100::1]'
  ])('refuses the special-purpose address %s', (host) => {
    expect(publicHttpsUrl(`https://${host}/photo`)).toBeUndefined();
  });

  test.each([
    '93.184.216.34',
    '[2606:2800:220:1::1]',
    '[64:ff9b::5db8:d822]',
    '[2002:5db8:d822::1]'
  ])('accepts the public address %s', (host) => {
    expect(publicHttpsUrl(`https://${host}/photo`)).toBeInstanceOf(URL);
  });
});

describe('publicAddressLookup', () => {
  /** Resolves with the mocked addresses of node:dns. */
  const resolve = (
    addresses: { address: string; family: number }[] | Error,
    all = false
  ) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const dns = require('node:dns');
    jest
      .spyOn(dns, 'lookup')
      .mockImplementation((_host: unknown, _options: unknown, done: any) =>
        addresses instanceof Error ? done(addresses) : done(null, addresses)
      );
    return new Promise<{ error: any; address: any; family?: number }>(
      (settle) =>
        publicAddressLookup(
          'cdn.example.com',
          { all },
          (error, address, family) => settle({ error, address, family })
        )
    );
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('answers the public address the connection is made to', async () => {
    await expect(
      resolve([{ address: '93.184.216.34', family: 4 }])
    ).resolves.toEqual({ error: null, address: '93.184.216.34', family: 4 });
    await expect(
      resolve([{ address: '2606:2800:220:1::1', family: 6 }], true)
    ).resolves.toMatchObject({
      address: [{ address: '2606:2800:220:1::1', family: 6 }]
    });
  });

  test.each([
    ['a private address', [{ address: '10.0.0.7', family: 4 }]],
    [
      'the cloud metadata endpoint',
      [{ address: '169.254.169.254', family: 4 }]
    ],
    [
      'a loopback among public ones',
      [
        { address: '93.184.216.34', family: 4 },
        { address: '::1', family: 6 }
      ]
    ],
    ['a mapped private IPv4', [{ address: '::ffff:127.0.0.1', family: 6 }]],
    ['no address', []]
  ])('refuses a host resolving to %s', async (_, addresses) => {
    const { error } = await resolve(addresses);

    expect(error).toMatchObject({ code: 'EPRIVATEADDRESS' });
  });

  test('passes the error of the resolution on', async () => {
    const failure = Object.assign(new Error('not found'), {
      code: 'ENOTFOUND'
    });

    await expect(resolve(failure)).resolves.toMatchObject({ error: failure });
  });
});

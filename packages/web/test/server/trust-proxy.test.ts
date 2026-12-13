import Fastify from 'fastify';
import { ConfigurationError } from '@appweaver/common';
import { trustProxyOption } from '../../server/trust-proxy';

describe('trustProxyOption', () => {
  test('keeps a boolean', () => {
    expect(trustProxyOption(true)).toBe(true);
    expect(trustProxyOption(false)).toBe(false);
  });

  test('reads the boolean strings of the environment', () => {
    for (const value of ['true', 'TRUE', ' yes ', 'on']) {
      expect(trustProxyOption(value)).toBe(true);
    }
    for (const value of ['false', 'no', 'off', '', '  ']) {
      expect(trustProxyOption(value)).toBe(false);
    }
  });

  test('reads a number of hops, zero trusting no proxy', () => {
    const trust = trustProxyOption('2') as (a: string, hop: number) => boolean;
    expect([0, 1, 2].map((hop) => trust('10.0.0.1', hop))).toEqual([
      true,
      true,
      false
    ]);
    expect(trustProxyOption(1)).toBeInstanceOf(Function);
    expect(trustProxyOption(0)).toBe(false);
    expect(trustProxyOption('0')).toBe(false);
  });

  test('reads a list of addresses, ranges and range names', () => {
    expect(
      trustProxyOption('10.0.0.0/8, 127.0.0.1,fd00::/8, ::1, Loopback')
    ).toEqual(['10.0.0.0/8', '127.0.0.1', 'fd00::/8', '::1', 'loopback']);
  });

  test.each([
    'proxy.local',
    '10.0.0.0/33',
    '::1/129',
    '10.0.0.1/8/1',
    '10.0.0.0/x',
    '127.0.0.1, nginx'
  ])('rejects %p', (value) => {
    expect(() => trustProxyOption(value)).toThrow(ConfigurationError);
  });

  test('names the invalid entries', () => {
    expect(() => trustProxyOption('127.0.0.1, nginx')).toThrow(
      /SERVER_TRUST_PROXY.*not nginx/
    );
  });

  test('rejects a negative or fractional number of hops', () => {
    expect(() => trustProxyOption(-1)).toThrow(ConfigurationError);
    expect(() => trustProxyOption(1.5)).toThrow(/positive integer/);
  });

  describe('request.ip of Fastify', () => {
    const ipOf = async (
      value: boolean | number | string,
      forwardedFor: string,
      remoteAddress = '10.0.0.2'
    ): Promise<string> => {
      const server = Fastify({ trustProxy: trustProxyOption(value) });
      server.get('/', async (request) => request.ip);
      const response = await server.inject({
        url: '/',
        remoteAddress,
        headers: { 'x-forwarded-for': forwardedFor }
      });
      await server.close();
      return response.body;
    };

    test('ignores the header by default', async () => {
      expect(await ipOf(false, '1.2.3.4')).toBe('10.0.0.2');
    });

    test('takes the address the trusted hop appended, not the one the client sent', async () => {
      expect(await ipOf(1, '1.2.3.4, 203.0.113.7')).toBe('203.0.113.7');
      expect(await ipOf('10.0.0.0/8', '1.2.3.4, 203.0.113.7')).toBe(
        '203.0.113.7'
      );
    });

    test('ignores the header of a connection that is not a trusted proxy', async () => {
      expect(await ipOf('10.0.0.0/8', '1.2.3.4', '198.51.100.9')).toBe(
        '198.51.100.9'
      );
    });

    test('trusts the client with true', async () => {
      expect(await ipOf(true, '1.2.3.4, 203.0.113.7')).toBe('1.2.3.4');
    });
  });
});

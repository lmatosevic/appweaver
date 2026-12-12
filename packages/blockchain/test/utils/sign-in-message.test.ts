import { SignInMessage } from '../../types';
import {
  formatSignInMessage,
  parseSignInMessage
} from '../../utils/sign-in-message';

const ADDRESS = '0x52908400098527886E0F7030069857D2E4169EE7';

const fields: SignInMessage = {
  address: ADDRESS,
  chainId: 1,
  domain: 'app.example.com',
  nonce: 'abcdefgh12345678',
  uri: 'https://app.example.com/login',
  version: '1',
  issuedAt: new Date('2026-01-01T00:00:00.000Z')
};

describe('formatSignInMessage', () => {
  test('writes the required fields in the format of EIP-4361', () => {
    expect(formatSignInMessage(fields)).toBe(
      [
        'app.example.com wants you to sign in with your Ethereum account:',
        ADDRESS,
        '',
        '',
        'URI: https://app.example.com/login',
        'Version: 1',
        'Chain ID: 1',
        'Nonce: abcdefgh12345678',
        'Issued At: 2026-01-01T00:00:00.000Z'
      ].join('\n')
    );
  });

  test('writes every optional field', () => {
    expect(
      formatSignInMessage(
        {
          ...fields,
          scheme: 'https',
          statement: 'Sign in with your wallet.',
          expirationTime: new Date('2026-01-01T00:05:00.000Z'),
          notBefore: new Date('2026-01-01T00:00:01.000Z'),
          requestId: 'request-1',
          resources: ['https://example.com/a', 'ipfs://b']
        },
        'Solana'
      )
    ).toBe(
      [
        'https://app.example.com wants you to sign in with your Solana account:',
        ADDRESS,
        '',
        'Sign in with your wallet.',
        '',
        'URI: https://app.example.com/login',
        'Version: 1',
        'Chain ID: 1',
        'Nonce: abcdefgh12345678',
        'Issued At: 2026-01-01T00:00:00.000Z',
        'Expiration Time: 2026-01-01T00:05:00.000Z',
        'Not Before: 2026-01-01T00:00:01.000Z',
        'Request ID: request-1',
        'Resources:',
        '- https://example.com/a',
        '- ipfs://b'
      ].join('\n')
    );
  });

  test('issues a message telling no time now', () => {
    const before = Date.now();

    const message = formatSignInMessage({ ...fields, issuedAt: undefined });

    const issuedAt = parseSignInMessage(message).issuedAt!.getTime();
    expect(issuedAt).toBeGreaterThanOrEqual(before);
    expect(issuedAt).toBeLessThanOrEqual(Date.now());
  });

  test('writes an empty request ID and no empty resources', () => {
    const message = formatSignInMessage({
      ...fields,
      requestId: '',
      resources: []
    });

    expect(message.endsWith('\nRequest ID: ')).toBe(true);
    expect(parseSignInMessage(message)).toEqual({ ...fields, requestId: '' });
  });
});

describe('parseSignInMessage', () => {
  test('reads the fields of a message it wrote', () => {
    expect(parseSignInMessage(formatSignInMessage(fields))).toEqual(fields);

    const all: SignInMessage = {
      ...fields,
      domain: 'localhost:3000',
      scheme: 'http',
      statement: 'Sign in with your wallet.',
      expirationTime: new Date('2026-01-01T00:05:00.000Z'),
      notBefore: new Date('2026-01-01T00:00:01.000Z'),
      requestId: 'request-1',
      resources: ['https://example.com/a', 'ipfs://b']
    };
    expect(parseSignInMessage(formatSignInMessage(all))).toEqual(all);
  });

  test('reads a message of the accounts of another chain', () => {
    const message = formatSignInMessage(fields, 'Solana');

    expect(parseSignInMessage(message, 'Solana')).toEqual(fields);
    expect(() => parseSignInMessage(message)).toThrow(
      expect.objectContaining({
        code: 'BLOCKCHAIN_SIGNATURE_INVALID',
        details: { reason: 'message' }
      })
    );
  });

  test.each([
    ['any text', 'Hello'],
    ['a short nonce', formatSignInMessage({ ...fields, nonce: 'abc' })],
    [
      'a nonce with other characters',
      formatSignInMessage({ ...fields, nonce: 'abcdefgh-123' })
    ],
    ['a trailing line', `${formatSignInMessage(fields)}\nNonce: 12345678`],
    [
      'a field hidden in the statement',
      formatSignInMessage({
        ...fields,
        statement: 'Hi\n\nURI: https://evil.example'
      })
    ],
    ['a missing field', formatSignInMessage(fields).replace('Version: 1\n', '')]
  ])('rejects %s', (_name, message) => {
    expect(() => parseSignInMessage(message)).toThrow(
      expect.objectContaining({
        code: 'BLOCKCHAIN_SIGNATURE_INVALID',
        message: 'The message is not a sign-in message (EIP-4361)',
        details: { reason: 'message' }
      })
    );
  });

  test('rejects an invalid time', () => {
    const message = formatSignInMessage(fields).replace(
      '2026-01-01T00:00:00.000Z',
      'yesterday'
    );

    expect(() => parseSignInMessage(message)).toThrow(
      expect.objectContaining({
        code: 'BLOCKCHAIN_SIGNATURE_INVALID',
        message: "The message has an invalid time 'yesterday'"
      })
    );
  });
});

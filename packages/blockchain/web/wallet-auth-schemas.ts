import { Type } from 'typebox';
import { ErrorCode } from '@appweaver/common';
import { createSchemaModel } from '@appweaver/core';
import { AuthenticationResponse, errorResponses } from '@appweaver/web';

const ADDRESS = '0x52908400098527886E0F7030069857D2E4169EE7';
const NONCE =
  '9f2c1d7e5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d';
const MESSAGE =
  'app.example.com wants you to sign in with your Ethereum account:\n' +
  `${ADDRESS}\n\nSign in with your wallet.\n\nURI: https://app.example.com\n` +
  `Version: 1\nChain ID: 1\nNonce: ${NONCE}\nIssued At: 2026-01-01T00:00:00.000Z`;

const TAGS = ['Authentication'];

/** The codes of a message or a signature that is not accepted, and of the network verifying a contract wallet. */
const VERIFY_ERRORS = [
  ErrorCode.BlockchainSignatureInvalid,
  ErrorCode.BlockchainAddressInvalid,
  ErrorCode.BlockchainRequestFailed,
  ErrorCode.BlockchainNetworkUnavailable,
  ErrorCode.MemoryUnavailable
];

const WalletChallengeRequest = Type.Object(
  {
    address: Type.Optional(
      Type.String({
        maxLength: 128,
        description:
          'The address signing: the answer then has the message to sign as it is',
        example: ADDRESS
      })
    ),
    chainId: Type.Optional(
      Type.Integer({
        minimum: 1,
        description:
          'The ID of the chain of the wallet, one of the allowed networks. Default: the first one',
        example: 1
      })
    )
  },
  { $id: 'WalletChallengeRequest' }
);

const WalletChallengeResponse = Type.Object(
  {
    nonce: Type.String({
      description: 'The nonce of the message, used once',
      example: NONCE
    }),
    expiresAt: Type.String({ format: 'date-time' }),
    chainId: Type.Integer({ example: 1 }),
    statement: Type.String({
      description:
        'The statement the message must carry, empty for none: the one of a sign-in, or of the link of a wallet',
      example: 'Sign in with your wallet.'
    }),
    message: Type.Optional(
      Type.String({
        description:
          'The message to sign (EIP-4361), for a request telling the address',
        example: MESSAGE
      })
    )
  },
  { $id: 'WalletChallengeResponse' }
);

const signedMessage = {
  message: Type.String({
    maxLength: 4096,
    description: 'The sign-in message the wallet signed (EIP-4361)',
    example: MESSAGE
  }),
  signature: Type.String({
    pattern: '^0x[0-9a-fA-F]+$',
    maxLength: 16384,
    description: 'The signature of the message',
    example: `0x${'ab'.repeat(65)}`
  })
};

const WalletLoginRequest = Type.Object(
  {
    ...signedMessage,
    deviceToken: Type.Optional(
      Type.String({
        description:
          'The token of a device the user passed 2FA on and asked to trust, skipping 2FA on it'
      })
    )
  },
  { $id: 'WalletLoginRequest' }
);

const WalletLinkRequest = Type.Object(
  {
    ...signedMessage,
    password: Type.Optional(
      Type.String({
        description:
          'The password of the user, required for a user who has one',
        example: 'yourPassword123!'
      })
    )
  },
  { $id: 'WalletLinkRequest' }
);

const LinkedWalletResponse = Type.Object(
  {
    address: Type.String({ example: ADDRESS.toLowerCase() }),
    linkedAt: Type.String({ format: 'date-time' }),
    lastLoginAt: Type.String({ format: 'date-time' }),
    chainId: Type.Optional(
      Type.Integer({
        description:
          'The chain of a smart contract wallet, which signs in on that chain only',
        example: 1
      })
    )
  },
  { $id: 'LinkedWallet' }
);

const WalletAddressParams = Type.Object({
  address: Type.String({ maxLength: 128, example: ADDRESS })
});

/**
 * Returns the schemas of the routes of the wallet sign-in, their models defined by the call. Their security and the
 * error responses of their authentication and bot checks are the ones `registerRoute` adds.
 *
 * @return The schema of each route.
 */
export function walletAuthSchemas() {
  const challenge = {
    body: createSchemaModel(WalletChallengeRequest),
    response: {
      200: createSchemaModel(WalletChallengeResponse),
      ...errorResponses(...VERIFY_ERRORS)
    }
  };
  const linkedWallet = createSchemaModel(LinkedWalletResponse);
  return {
    challenge: {
      tags: TAGS,
      summary: 'Issue the nonce of a wallet sign-in',
      description:
        'Issues a nonce used once, and for a request telling the address of the wallet the sign-in message ' +
        '(EIP-4361) to sign as it is.',
      ...challenge
    },
    login: {
      tags: TAGS,
      summary: 'Sign in with a wallet',
      description:
        'Signs in the user of a wallet with a signed sign-in message (EIP-4361). The tokens are the ones of any ' +
        'sign-in, of the `twoFactor` scope for a user with a 2FA method.',
      body: createSchemaModel(WalletLoginRequest),
      response: {
        200: createSchemaModel(AuthenticationResponse),
        ...errorResponses(
          ...VERIFY_ERRORS,
          ErrorCode.BlockchainWalletNotLinked,
          ErrorCode.AuthInvalidCredentials
        )
      }
    },
    linkChallenge: {
      tags: TAGS,
      summary: 'Issue the nonce linking a wallet',
      description:
        'Issues the nonce of the message linking a wallet to the user signed in, accepted from that user only.',
      ...challenge
    },
    link: {
      tags: TAGS,
      summary: 'Link a wallet',
      description:
        'Links a wallet to the user signed in, with a sign-in message signed for the nonce of the link. A user ' +
        'with a password confirms it, since the wallet signs them in from then on.',
      body: createSchemaModel(WalletLinkRequest),
      response: {
        200: linkedWallet,
        ...errorResponses(
          ...VERIFY_ERRORS,
          ErrorCode.BlockchainWalletLinked,
          ErrorCode.AuthPasswordRequired,
          ErrorCode.AuthInvalidCredentials
        )
      }
    },
    list: {
      tags: TAGS,
      summary: 'List the wallets of the user',
      description: 'Lists the wallets linked to the user signed in.',
      response: { 200: Type.Array(linkedWallet) }
    },
    unlink: {
      tags: TAGS,
      summary: 'Unlink a wallet',
      description:
        'Unlinks a wallet of the user signed in. The last wallet of a user without a password is kept.',
      params: WalletAddressParams,
      response: {
        204: Type.Null(),
        ...errorResponses(
          ErrorCode.BlockchainWalletNotLinked,
          ErrorCode.BlockchainWalletRequired
        )
      }
    }
  };
}

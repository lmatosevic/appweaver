import { BlockchainError, ErrorCode } from '@appweaver/common';
import { SignInMessage } from '../types';

const MESSAGE =
  /^(?:(?<scheme>[a-zA-Z][a-zA-Z0-9+.-]*):\/\/)?(?<domain>[a-zA-Z0-9.-]+(?::\d{1,5})?) wants you to sign in with your (?<account>[^\n]+) account:\n(?<address>[^\s]+)\n\n(?:(?<statement>[^\n]+)\n)?\nURI: (?<uri>[^\n]+)\nVersion: (?<version>[^\n]+)\nChain ID: (?<chainId>\d+)\nNonce: (?<nonce>[a-zA-Z0-9]{8,})\nIssued At: (?<issuedAt>[^\n]+)(?:\nExpiration Time: (?<expirationTime>[^\n]+))?(?:\nNot Before: (?<notBefore>[^\n]+))?(?:\nRequest ID: (?<requestId>[^\n]*))?(?:\nResources:(?<resources>(?:\n- [^\n]+)+))?$/;

/**
 * Writes a sign-in message in the format of EIP-4361 (Sign-In with Ethereum), which CAIP-122 keeps for the other
 * chains with the name of their accounts.
 *
 * @param {SignInMessage} fields - The fields of the message, issued now when they tell no time.
 * @param {string} [account='Ethereum'] - The name of the accounts of the chain.
 * @return {string} The message a wallet signs.
 */
export function formatSignInMessage(
  fields: SignInMessage,
  account: string = 'Ethereum'
): string {
  const origin = fields.scheme
    ? `${fields.scheme}://${fields.domain}`
    : fields.domain;
  const lines = [
    `${origin} wants you to sign in with your ${account} account:`,
    fields.address,
    '',
    ...(fields.statement ? [fields.statement, ''] : ['']),
    `URI: ${fields.uri}`,
    `Version: ${fields.version}`,
    `Chain ID: ${fields.chainId}`,
    `Nonce: ${fields.nonce}`,
    `Issued At: ${(fields.issuedAt ?? new Date()).toISOString()}`,
    ...(fields.expirationTime
      ? [`Expiration Time: ${fields.expirationTime.toISOString()}`]
      : []),
    ...(fields.notBefore
      ? [`Not Before: ${fields.notBefore.toISOString()}`]
      : []),
    ...(fields.requestId !== undefined
      ? [`Request ID: ${fields.requestId}`]
      : []),
    ...(fields.resources?.length
      ? ['Resources:', ...fields.resources.map((resource) => `- ${resource}`)]
      : [])
  ];
  return lines.join('\n');
}

/**
 * Parses a sign-in message of the format of EIP-4361. The whole message must match the format, so a field cannot be
 * hidden in another one.
 *
 * @param {string} message - The message a wallet signed.
 * @param {string} [account='Ethereum'] - The name of the accounts of the chain the message must name.
 * @return {SignInMessage} The fields of the message.
 * @throws {BlockchainError} `BLOCKCHAIN_SIGNATURE_INVALID` for a message of another format, or with an invalid time.
 */
export function parseSignInMessage(
  message: string,
  account: string = 'Ethereum'
): SignInMessage {
  const groups = MESSAGE.exec(message)?.groups;
  if (!groups || groups.account !== account) {
    throw invalid('The message is not a sign-in message (EIP-4361)');
  }
  const time = (name: string): Date | undefined => {
    const value = groups[name];
    if (value === undefined) {
      return undefined;
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      throw invalid(`The message has an invalid time '${value}'`);
    }
    return date;
  };
  return {
    address: groups.address,
    chainId: Number(groups.chainId),
    domain: groups.domain,
    nonce: groups.nonce,
    uri: groups.uri,
    version: groups.version,
    issuedAt: time('issuedAt'),
    ...(groups.scheme ? { scheme: groups.scheme } : {}),
    ...(groups.statement ? { statement: groups.statement } : {}),
    ...(groups.expirationTime
      ? { expirationTime: time('expirationTime') }
      : {}),
    ...(groups.notBefore ? { notBefore: time('notBefore') } : {}),
    ...(groups.requestId !== undefined ? { requestId: groups.requestId } : {}),
    ...(groups.resources
      ? {
          resources: groups.resources
            .split('\n- ')
            .slice(1)
            .map((resource) => resource.trim())
        }
      : {})
  };
}

function invalid(reason: string): BlockchainError {
  return new BlockchainError(ErrorCode.BlockchainSignatureInvalid, reason, {
    reason: 'message'
  });
}

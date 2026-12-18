import {
  AUTH_IDENTIFIER_CHANGE,
  AuthSource,
  AuthUser,
  createLogger,
  ResourceId,
  TwoFactorMethodType,
  uncapitalize
} from '@appweaver/common';
import { define, injectAll, injectService } from '@appweaver/core';
import { toDatabaseError } from '../database/database-error';

const logger = createLogger('security');

/** A change of the email address or the phone number of a user of the auth model. */
export type AuthIdentifierChange = {
  /** The user after the change */
  authUser: AuthUser;
  /** The user before the change */
  previous: AuthUser;
  /** Whether the email address changed, letter case aside */
  email: boolean;
  /** Whether the phone number changed */
  phone: boolean;
};

export type AuthIdentifierChangeListener = (
  change: AuthIdentifierChange
) => Promise<void> | void;

/** The providers of the connected accounts linked by the email address of a user, never the wallets. */
const OAUTH2_PROVIDERS: string[] = Object.values(AuthSource).filter((source) =>
  source.startsWith('oauth2')
);

/**
 * Registers a listener called once the email address or the phone number of a user of the auth model changed through
 * its service, after what depended on the previous one was dismissed: the 2FA method sending codes to it, the trusted
 * devices and, for an email address, the linked OAuth2 provider accounts. The update waits for the listener.
 *
 * @example
 * onAuthIdentifierChange(async ({ authUser, previous, email }) => {
 *   if (email) {
 *     await notifyEmailChanged(previous.email, authUser.email);
 *   }
 * });
 *
 * @param {AuthIdentifierChangeListener} listener - The listener.
 */
export function onAuthIdentifierChange(
  listener: AuthIdentifierChangeListener
): void {
  // In an object, since the context instantiates a function it holds
  define({ listener }, AUTH_IDENTIFIER_CHANGE, 'append');
}

/**
 * Compares two email addresses the way the change of one is detected: letter case is no change.
 *
 * @param {string | null} [a] - An email address.
 * @param {string | null} [b] - Another one.
 * @return {boolean} Whether they are the same address.
 */
export function isSameEmail(a?: string | null, b?: string | null): boolean {
  return (
    typeof a === 'string' &&
    typeof b === 'string' &&
    a.toLowerCase() === b.toLowerCase()
  );
}

/**
 * Completes the written data of a user whose email address or phone number changes, before the update: a new email
 * address is not verified and signs the user out of every session, a new phone number is not verified, so the proof of
 * the previous one is never carried over. A write setting `verifiedEmail`, `verifiedPhone` or `logoutAt` itself keeps
 * its value.
 *
 * @param {string} modelName - The name of the auth model.
 * @param {ResourceId} id - The id of the user.
 * @param {Partial<AuthUser>} data - The written data, completed in place.
 */
export async function resetChangedIdentifiers(
  modelName: string,
  id: ResourceId,
  data: Partial<AuthUser>
): Promise<void> {
  const writesEmail = typeof data.email === 'string';
  const writesPhone = data.phone !== undefined;
  if (!writesEmail && !writesPhone) {
    return;
  }

  const current = await injectService(modelName).client.findUnique({
    where: { id },
    select: { email: true, phone: true }
  });
  if (!current) {
    return;
  }

  if (writesEmail && !isSameEmail(current.email, data.email)) {
    data.verifiedEmail ??= false;
    data.logoutAt ??= new Date();
  }
  if (writesPhone && (current.phone ?? null) !== (data.phone ?? null)) {
    data.verifiedPhone ??= false;
  }
}

/**
 * Dismisses what depended on the previous email address or phone number of a user, after the update changing it: the
 * `Email` or `Sms` 2FA method sending the codes to it, the trusted devices skipping 2FA, the recovery codes of a user
 * left without a method, and the OAuth2 provider accounts linked by the previous email address. Then calls the
 * listeners of {@link onAuthIdentifierChange}.
 *
 * @param {string} modelName - The name of the auth model.
 * @param {AuthUser} authUser - The updated user.
 * @param {AuthUser} previous - The user before the update.
 * @throws {DatabaseError} If a removal fails.
 */
export async function dismissChangedIdentifiers(
  modelName: string,
  authUser: AuthUser,
  previous: AuthUser
): Promise<void> {
  const email = !isSameEmail(previous.email, authUser.email);
  const phone = (previous.phone ?? null) !== (authUser.phone ?? null);
  if (!email && !phone) {
    return;
  }

  const owner = { [`${uncapitalize(modelName)}Id`]: authUser.id };
  const methods = [
    ...(email ? [TwoFactorMethodType.Email] : []),
    ...(phone ? [TwoFactorMethodType.Sms] : [])
  ];

  try {
    const removedMethods = await removeMethods(owner, methods);
    const devices = await deleteOwned('TrustedDevice', owner);
    const accounts = email
      ? await deleteOwned('ConnectedAccount', {
          ...owner,
          provider: { in: OAUTH2_PROVIDERS }
        })
      : 0;

    logger.info(
      {
        id: authUser.id,
        email,
        phone,
        twoFactorMethods: removedMethods,
        trustedDevices: devices,
        connectedAccounts: accounts
      },
      'Auth user identifier changed, what depended on the previous one dismissed'
    );
  } catch (e) {
    throw toDatabaseError(e);
  }

  for (const { listener } of injectAll<{
    listener: AuthIdentifierChangeListener;
  }>(AUTH_IDENTIFIER_CHANGE)) {
    await listener({ authUser, previous, email, phone });
  }
}

/**
 * Removes the 2FA methods of the given types of a user for good, and the recovery codes once no confirmed method is
 * left, since they only stand in for the methods.
 */
async function removeMethods(
  owner: Record<string, unknown>,
  types: TwoFactorMethodType[]
): Promise<number> {
  const removed = await deleteOwned('TwoFactorMethod', {
    ...owner,
    type: { in: types }
  });
  if (removed === 0) {
    return 0;
  }

  const left: number = await injectService('TwoFactorMethod').client.count({
    where: { ...owner, confirmedAt: { not: null } }
  });
  if (left === 0) {
    await deleteOwned('TwoFactorRecoveryCode', owner);
  }
  return removed;
}

/** Deletes the matching records of a model of the auth data, none when the application does not have the model. */
async function deleteOwned(
  modelName: string,
  where: Record<string, unknown>
): Promise<number> {
  const service = injectService(modelName, false);
  if (!service) {
    return 0;
  }
  const { count } = await service.client.deleteMany({ where });
  return count;
}

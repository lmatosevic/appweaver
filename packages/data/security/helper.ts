import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  AuthError,
  AuthSource,
  AuthUser,
  config,
  ErrorCode,
  IResourceService,
  isResourceAuthModel,
  isResourceAuthService,
  PASSWORD_CHECK,
  Permission,
  RESOURCE_NAME,
  ResourceModel,
  ValidationResult
} from '@appweaver/common';
import { passwordConfig } from './auth-config';
import { keepsTable } from '../database/database-config';
import { context } from '@appweaver/core/internal';
import { define, injectAll, injectService } from '@appweaver/core';

type Argon2Params = { m: number; t: number; p: number };

/** The Argon2id cost of new password hashes (OWASP minimum): m KiB of memory, t passes, p lanes. Each hash stores its
 * own, and {@link needsRehash} flags the ones made with other parameters */
const ARGON2_PARAMS: Argon2Params = { m: 19456, t: 2, p: 1 };

const ARGON2_VERSION = 19;

const ARGON2_SALT_BYTES = 16;

const ARGON2_KEY_BYTES = 32;

/** A stored hash in the PHC string format, i.e. `$argon2id$v=19$m=19456,t=2,p=1$<salt>$<key>` with unpadded base64
 * salt and key */
const ARGON2_HASH_PATTERN =
  /^\$argon2id\$v=(\d+)\$m=(\d{1,7}),t=(\d{1,3}),p=(\d{1,3})\$([A-Za-z0-9+/]{11,})\$([A-Za-z0-9+/]{6,})$/;

/**
 * Evaluates and retrieves the resource authentication model from the available resource models.
 *
 * The function iterates through the resource models in the given context and returns the first model
 * that satisfies the `isResourceAuthModel` condition. If no such model is found, it returns undefined.
 *
 * @return {ResourceModel | undefined} The resource authentication model if present, otherwise undefined.
 */
export function resourceAuthModel(): ResourceModel | undefined {
  for (const model of context.resource.models.values()) {
    if (isResourceAuthModel(model)) {
      return model;
    }
  }
}

/**
 * Provides authentication service for a resource by identifying and injecting
 * the appropriate resource authentication service if available.
 *
 * @return {IResourceService<AuthUser, AuthUser> | undefined} The resource authentication service
 *         instance if found, otherwise undefined.
 */
export function resourceAuthService():
  | IResourceService<AuthUser, AuthUser>
  | undefined {
  for (const service of context.resource.services.values()) {
    if (isResourceAuthService(service)) {
      return injectService(
        service[RESOURCE_NAME] as string
      ) as IResourceService<AuthUser, AuthUser>;
    }
  }
}

/**
 * Hashes a plain text password with the Argon2id function of the runtime and a random salt. The hash holds the
 * Argon2 parameters and the salt, in the PHC string format `$argon2id$v=19$m=19456,t=2,p=1$<salt>$<key>`.
 *
 * @param {string} password - The plain text password to be hashed.
 * @return {Promise<string>} A promise that resolves to the hashed password.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(ARGON2_SALT_BYTES);
  const key = await deriveKey(password, salt, ARGON2_PARAMS, ARGON2_KEY_BYTES);

  const { m, t, p } = ARGON2_PARAMS;
  return `$argon2id$v=${ARGON2_VERSION}$m=${m},t=${t},p=${p}$${toPhcBase64(salt)}$${toPhcBase64(key)}`;
}

/**
 * Validates a plain text password against a hashed password, using the parameters stored in the hash. A hash not in
 * the form {@link hashPassword} produces never matches.
 *
 * @param {string} password - The plain text password to validate.
 * @param {string} passwordHash - The hashed password to compare against.
 * @return {Promise<boolean>} Returns a promise that resolves to `true` if the password matches the hash,
 * otherwise `false`.
 */
export async function checkPassword(
  password: string,
  passwordHash: string
): Promise<boolean> {
  const parsed = parseHash(passwordHash);
  if (!parsed) {
    return false;
  }

  const key = await deriveKey(
    password,
    parsed.salt,
    parsed.params,
    parsed.key.length
  );

  return timingSafeEqual(key, parsed.key);
}

/**
 * Tells whether a password hash was made with other parameters than {@link hashPassword} uses now, so it should be
 * replaced with a new hash of the password, e.g. on the next successful login.
 *
 * @param {string} passwordHash - The stored password hash.
 * @return {boolean} `true` if the hash is not a current Argon2id hash, otherwise `false`.
 */
export function needsRehash(passwordHash: string): boolean {
  const parsed = parseHash(passwordHash);
  return (
    !parsed ||
    parsed.key.length !== ARGON2_KEY_BYTES ||
    parsed.params.m !== ARGON2_PARAMS.m ||
    parsed.params.t !== ARGON2_PARAMS.t ||
    parsed.params.p !== ARGON2_PARAMS.p
  );
}

/**
 * Updates the password hash for a given user and optionally logs the user out by setting a logout timestamp.
 *
 * @param {Partial<AuthUser>} authUser - The user object containing authentication details. Only partial fields are
 * expected.
 * @param {string} [password] - The new password to hash and set for the user. If not provided, no password update
 * occurs.
 * @param {boolean} [logout=false] - Indicates whether to log the user out by setting the logout timestamp.
 * @return Resolves when the password hash is updated and optional logout processing is complete.
 * @throws {AuthError} `AUTH_PASSWORD_WEAK` if the provided password does not satisfy password complexity requirements.
 */
export async function updatePasswordHash(
  authUser: Partial<AuthUser>,
  password?: string,
  logout: boolean = false
): Promise<void> {
  if (password) {
    if (!passwordConfig.ENABLED) {
      throw new AuthError(
        ErrorCode.AuthPasswordDisabled,
        'Password creation is not supported'
      );
    }

    const result = await validatePassword(password);
    if (!result.valid) {
      throw new AuthError(ErrorCode.AuthPasswordWeak, result.message, {
        reason: result.message
      });
    }

    authUser.passwordHash = await hashPassword(password);
    if (logout) {
      authUser.logoutAt = new Date();
    }
  }
  delete (authUser as { password?: string }).password;
}

/** A check of a new password beside its complexity, i.e. against the breached passwords, returning why it rejects it. */
export type PasswordCheck = (
  password: string
) => Promise<string | undefined> | string | undefined;

/**
 * Registers a check of every new password (a sign-up, a change, a reset) run after its complexity, i.e. against the
 * breached passwords of Have I Been Pwned. A check returning a reason rejects the password with `AUTH_PASSWORD_WEAK`.
 *
 * @example
 * registerPasswordCheck(async (password) =>
 *   (await isBreached(password)) ? 'The password appeared in a data breach' : undefined
 * );
 *
 * @param {PasswordCheck} check - The check.
 */
export function registerPasswordCheck(check: PasswordCheck): void {
  // In an object, since the context instantiates a function it holds
  define({ check }, PASSWORD_CHECK, 'append');
}

/**
 * Validates a new password: its complexity, then the checks of `registerPasswordCheck`.
 *
 * @param {string} password - The password.
 * @return {Promise<ValidationResult>} Whether it is valid, with the reason of a rejection.
 */
export async function validatePassword(
  password: string
): Promise<ValidationResult> {
  const complexity = validatePasswordComplexity(password);
  if (!complexity.valid) {
    return complexity;
  }
  for (const { check } of injectAll<{ check: PasswordCheck }>(PASSWORD_CHECK)) {
    const reason = await check(password);
    if (reason) {
      return { valid: false, message: reason };
    }
  }
  return complexity;
}

/**
 * Validates the complexity of a given password based on the configured rules.
 * @param {string} password - The password to be validated.
 * @return {ValidationResult} An object with the validation result and message.
 */
export function validatePasswordComplexity(password: string): ValidationResult {
  const minLength = passwordConfig.MIN_LENGTH;
  if (password.length < minLength) {
    return {
      valid: false,
      message: `Password must be at least ${minLength} characters long`
    };
  }

  const maxLength = passwordConfig.MAX_LENGTH;
  if (password.length > maxLength) {
    return {
      valid: false,
      message: `Password must not be longer than ${maxLength} characters`
    };
  }

  if (!/[A-Z]/.test(password) && passwordConfig.UPPERCASE) {
    return {
      valid: false,
      message: `Password must have at least one uppercase character`
    };
  }

  if (!/[a-z]/.test(password) && passwordConfig.LOWERCASE) {
    return {
      valid: false,
      message: `Password must have at least one lowercase character`
    };
  }

  if (!/[0-9]/.test(password) && passwordConfig.NUMERIC) {
    return {
      valid: false,
      message: `Password must have at least one numeric character`
    };
  }

  if (!/[^A-Za-z0-9]/.test(password) && passwordConfig.SPECIAL) {
    return {
      valid: false,
      message: `Password must have at least one special character`
    };
  }

  return { valid: true, message: 'OK' };
}

/**
 * Checks whether at least one OAuth2 provider is enabled, by resolving each OAuth2 auth source to its
 * `SECURITY_OAUTH2_<PROVIDER>_ENABLED` config flag. New providers are picked up automatically as long as they follow
 * that naming convention.
 *
 * @return {boolean} True when any OAuth2 provider is enabled.
 */
export function isOAuth2Enabled(): boolean {
  // Read by the flattened keys, since the OAuth2 config belongs to the web module
  return Object.values(AuthSource)
    .filter((source) => source.startsWith('oauth2'))
    .some((source) =>
      config.bool(
        `SECURITY_OAUTH2_${source.replace('oauth2', '').toUpperCase()}_ENABLED`,
        false
      )
    );
}

/**
 * Checks whether the accounts of the users at other identity providers are stored, in the `ConnectedAccount` model:
 * with an OAuth2 provider enabled, or the wallet sign-in of `@appweaver/blockchain`, a wallet being such an account.
 *
 * @return {boolean} True when the auth model has its `connectedAccounts`.
 */
export function usesConnectedAccounts(): boolean {
  // Read by the flattened key, since the wallet sign-in config belongs to the blockchain module
  return isOAuth2Enabled() || config.bool('BLOCKCHAIN_AUTH_ENABLED', false);
}

/**
 * Checks if the two-factor authentication is enabled, so the auth model has the `TwoFactorMethod` relation.
 *
 * @return {boolean} True if 2FA is enabled or its database table is kept.
 */
export function isTwoFactorEnabled(): boolean {
  // Read by the flattened key, since the 2FA config belongs to the web module
  return (
    config.bool('SECURITY_ACCOUNT_TWO_FACTOR_ENABLED', false) ||
    keepsTable('TwoFactorMethod')
  );
}

/**
 * Checks if the given user has a specific role.
 *
 * @param {AuthUser} authUser - The authenticated user object containing role information.
 * @param {string} role - The name of the role to check for.
 * @return {boolean} True if the user has the specified role; otherwise, false.
 */
export function hasRole(authUser: AuthUser, role: string): boolean {
  return authUser.roles.some((r) => r.name === role);
}

/**
 * Checks if the authenticated user has the required roles based on the specified operator.
 *
 * @param {AuthUser} authUser - The authenticated user whose roles are being checked.
 * @param {Array<string> | undefined} roles - The list of roles to check against. If undefined, the method returns
 * true`.
 * @param {'or' | 'and'} [operator='or'] - The logical operator for role matching. Use 'or' to check if the user has at
 * least one role, and 'and' to check if the user has all roles.
 * @return {boolean} Returns `true` if the user satisfies the role check based on the specified operator, otherwise
 * `false`.
 */
export function hasRoles(
  authUser: AuthUser,
  roles: Array<string> | undefined,
  operator: 'or' | 'and' = 'or'
): boolean {
  if (!roles) {
    return true;
  }

  const predicate = (role: string) => hasRole(authUser, role);

  return operator === 'and' ? roles.every(predicate) : roles.some(predicate);
}

/**
 * Determines if the authenticated user has the specified permission.
 *
 * @param {AuthUser} authUser - The authenticated user object containing roles and permissions.
 * @param {string} permission - The name of the permission to check for.
 * @return {boolean} Returns true if the user has the specified permission, otherwise false.
 */
export function hasPermission(authUser: AuthUser, permission: string): boolean {
  return userPermissions(authUser).some((p) => p.name === permission);
}

/**
 * Returns the permissions of a user: the ones it is narrowed to by the scope of an API key, otherwise the ones of its
 * roles, each once.
 *
 * @param {AuthUser} authUser - The user.
 * @return {Permission[]} The permissions of the user.
 */
export function userPermissions(authUser: AuthUser): Permission[] {
  if (authUser.permissions) {
    return authUser.permissions;
  }
  const permissions = new Map<string, Permission>();
  for (const permission of authUser.roles.flatMap((r) => r.permissions)) {
    permissions.set(String(permission.id ?? permission.name), permission);
  }
  return [...permissions.values()];
}

/**
 * Narrows the owner of an API key to the scope of the key, its roles and permissions. A key with neither acts as its
 * owner. A key with a scope keeps only the roles it lists, that the owner still holds, and the permissions it lists
 * among the ones of those roles (or of all the roles of the owner, when it lists no role). The scope is checked
 * against the current roles of the owner on every request, so a key loses what its owner loses.
 *
 * @param {AuthUser} owner - The owner of the key.
 * @param {Object} scope - The roles and the permissions of the key, by their ids.
 * @return {AuthUser} The owner, narrowed to the scope of the key.
 */
export function scopeAuthUser(
  owner: AuthUser,
  scope: {
    roles?: { id: unknown }[] | null;
    permissions?: { id: unknown }[] | null;
  }
): AuthUser {
  const roleIds = new Set((scope.roles ?? []).map(({ id }) => String(id)));
  const permissionIds = new Set(
    (scope.permissions ?? []).map(({ id }) => String(id))
  );
  if (roleIds.size === 0 && permissionIds.size === 0) {
    return owner;
  }

  const roles = owner.roles.filter((role) => roleIds.has(String(role.id)));
  const permissions = userPermissions(
    roleIds.size ? { ...owner, roles } : owner
  ).filter(
    (permission) =>
      permissionIds.size === 0 || permissionIds.has(String(permission.id))
  );
  const allowed = new Set(permissions.map(({ id }) => String(id)));

  return {
    ...owner,
    roles: roles.map((role) => ({
      ...role,
      permissions: role.permissions.filter(({ id }) => allowed.has(String(id)))
    })),
    permissions
  };
}

/**
 * Checks that a user grants an API key only the roles and the permissions it holds itself, by their ids in the
 * relation input of the key (`[3, { id: 5 }]`).
 *
 * @param {AuthUser} owner - The user granting the scope, the owner of the key.
 * @param {Object} scope - The `roles` and the `permissions` input of the key.
 * @throws {AuthError} `AUTH_API_KEY_PERMISSION_DENIED` with the ids of the roles and the permissions the user does not
 * hold.
 */
export function checkApiKeyScope(
  owner: AuthUser,
  scope: { roles?: unknown; permissions?: unknown }
): void {
  const ownedRoles = new Set(owner.roles.map(({ id }) => String(id)));
  const ownedPermissions = new Set(
    userPermissions(owner).map(({ id }) => String(id))
  );

  const roles = relationIds(scope.roles).filter((id) => !ownedRoles.has(id));
  const permissions = relationIds(scope.permissions).filter(
    (id) => !ownedPermissions.has(id)
  );

  if (roles.length || permissions.length) {
    throw new AuthError(
      ErrorCode.AuthApiKeyPermissionDenied,
      'An API key cannot be given a role or a permission its owner does not hold',
      { roles, permissions }
    );
  }
}

/** The ids of a relation input: an id, an `{ id }` object, or a list of either. */
function relationIds(input: unknown): string[] {
  if (input === undefined || input === null) {
    return [];
  }
  return [input]
    .flat()
    .map((item) =>
      String(
        typeof item === 'object' && item !== null
          ? (item as { id: unknown }).id
          : item
      )
    );
}

/**
 * Checks if the authenticated user has the specified permissions based on the given operator.
 *
 * @param {AuthUser} authUser - The authenticated user object.
 * @param {string[] | undefined} permissions - The list of permissions to check. If undefined, it defaults to granting
 * access.
 * @param {'or' | 'and'} [operator='or'] - Determines whether all permissions (and) or at least one permission (or) must
 * be satisfied.
 * @return {boolean} Returns true if the user satisfies the permission requirements, false otherwise.
 */
export function hasPermissions(
  authUser: AuthUser,
  permissions: string[] | undefined,
  operator: 'or' | 'and' = 'or'
): boolean {
  if (!permissions) {
    return true;
  }

  const predicate = (perm: string) => hasPermission(authUser, perm);

  return operator === 'and'
    ? permissions.every(predicate)
    : permissions.some(predicate);
}

/**
 * Parses a PHC Argon2id hash, rejecting the parameters out of bounds, so a tampered hash cannot make the check exhaust
 * the memory or CPU.
 */
function parseHash(
  passwordHash: string
): { params: Argon2Params; salt: Buffer; key: Buffer } | null {
  const match = ARGON2_HASH_PATTERN.exec(passwordHash);
  if (!match || Number(match[1]) !== ARGON2_VERSION) {
    return null;
  }

  const params = {
    m: Number(match[2]),
    t: Number(match[3]),
    p: Number(match[4])
  };
  const bounded =
    params.p >= 1 &&
    params.p <= 16 &&
    params.m >= 8 * params.p &&
    params.m <= 262144 &&
    params.t >= 1 &&
    params.t <= 10;
  if (!bounded) {
    return null;
  }

  return {
    params,
    salt: Buffer.from(match[5], 'base64'),
    key: Buffer.from(match[6], 'base64')
  };
}

/**
 * Derives the Argon2id key of a password.
 */
function deriveKey(
  password: string,
  salt: Buffer,
  params: Argon2Params,
  keyBytes: number
): Promise<Buffer> {
  const parameters = {
    message: password,
    nonce: salt,
    memory: params.m,
    passes: params.t,
    parallelism: params.p,
    tagLength: keyBytes
  };

  return new Promise((resolve, reject) => {
    argon2('argon2id', parameters, (error, key) =>
      error ? reject(error) : resolve(key)
    );
  });
}

/** Encodes bytes in the unpadded base64 of the PHC string format. */
function toPhcBase64(bytes: Buffer): string {
  return bytes.toString('base64').replace(/=+$/, '');
}

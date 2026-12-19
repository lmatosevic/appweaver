import { AsyncLocalStorage } from 'node:async_hooks';
import { AuthSource, AuthType, AuthUser, ResourceId } from '@appweaver/common';

/** The authenticated user of the current call, i.e. of an HTTP request or of a job run with {@link runAs}. */
export type AuthContext = {
  authUser: AuthUser | null;
  authType: AuthType | null;
  authSource: AuthSource | null;
  /** The API key the user authenticated with, when the auth type is `apiKey`. */
  apiKey: unknown;
  /** The tenant the call acts in instead of the tenant of its user, i.e. the one the tenant header of a request names. */
  tenantId?: ResourceId | null;
  /** Whether the user reads every tenant, once {@link allTenantsAccess} has checked it for the call. */
  allTenantsAccess?: boolean;
};

const authStorage = new AsyncLocalStorage<AuthContext>();
const internalAccess = new AsyncLocalStorage<boolean>();

/**
 * Retrieves the currently authenticated user of the current call.
 *
 * @return {AuthUser | null | undefined} The authenticated user object if available, null if no user is authenticated,
 * or undefined outside of an auth context, i.e. in a job not run with {@link runAs}.
 */
export function currentAuthUser(): AuthUser | null | undefined {
  return authStorage.getStore()?.authUser;
}

/**
 * Retrieves the tenant of the current call, with `tenancy.enabled`: the tenant the call acts in (the tenant header
 * of a request, {@link runInTenant}), else the tenant of its authenticated user.
 *
 * @return {ResourceId | null} The id of the tenant, or null without a user or for a user without a tenant.
 */
export function currentTenantId(): ResourceId | null {
  const store = authStorage.getStore();
  return store?.tenantId ?? store?.authUser?.tenantId ?? null;
}

/**
 * Checks whether the user of the current call reads every tenant: never while the call acts in a tenant, else what
 * `check` answers for its user, asked once per call and kept for it. Without `check` it tells what the call has
 * found already.
 *
 * @param {Function} [check] - Decides for the user of the call, only `true` granting the access.
 * @return {boolean} True for a user reading every tenant.
 */
export function allTenantsAccess(
  check?: (authUser: AuthUser) => unknown
): boolean {
  const store = authStorage.getStore();
  if (!store?.authUser || (store.tenantId ?? null) !== null) {
    return false;
  }
  if (store.allTenantsAccess === undefined && check) {
    // Anything but true refuses it, a pending promise too
    store.allTenantsAccess = check(store.authUser) === true;
  }
  return store.allTenantsAccess === true;
}

/**
 * Runs a function acting in the given tenant, as a user of that tenant: {@link currentTenantId} returns it and
 * {@link allTenantsAccess} is false. Outside of an auth context the function runs as it is.
 *
 * @param {ResourceId} tenantId - The id of the tenant.
 * @param {Function} fn - The function to run.
 * @return {Object} The value returned by the function.
 */
export function runInTenant<T>(tenantId: ResourceId, fn: () => T): T {
  const store = authStorage.getStore();
  return store ? authStorage.run({ ...store, tenantId }, fn) : fn();
}

/**
 * Checks whether the current call is the application's own: outside of an auth context, so neither an HTTP request,
 * a realtime connection nor a call of {@link runAs}, i.e. a job, a seeder, a task or a test calling a service. The
 * resource and file services skip their policies for it, a policy receiving `null` only for an anonymous request (or a
 * call run as `runAs(null, ...)`).
 *
 * @return {boolean} True outside of an auth context.
 */
export function isSystemCall(): boolean {
  return authStorage.getStore() === undefined;
}

/**
 * Runs the given function with internal access, where the resource and file services skip the policies: the access
 * checks, the read and write restrictions, and the file access checks. Everything else, like the service hooks,
 * validation, events, and cache invalidation, still runs. Meant for the framework's own flows and trusted application
 * code, such as jobs and seeders, that act on behalf of the system rather than the requesting user.
 *
 * The internal access covers every call made while the function runs, including the ones made by the service hooks,
 * until a call of {@link runAs} inside it, which applies the policies of its user again.
 *
 * @param {Function} fn - The function to run with internal access.
 * @return {Object} The value returned by the function.
 */
export function withoutPolicies<T>(fn: () => T): T {
  return internalAccess.run(true, fn);
}

/**
 * Checks whether the current call runs with internal access: started by {@link withoutPolicies}, or the application's
 * own call outside of a request and of {@link runAs} ({@link isSystemCall}).
 *
 * @return {boolean} True if the policies are skipped for the current call, otherwise false.
 */
export function arePoliciesSkipped(): boolean {
  return internalAccess.getStore() === true || isSystemCall();
}

/**
 * Runs a function as the application itself, outside of the auth context of the current call, so it is a system call
 * ({@link isSystemCall}) skipping the policies, i.e. a queued job sent without a user.
 *
 * @param {Function} fn - The function to run.
 * @return {Object} The value returned by the function.
 */
export function runAsSystem<T>(fn: () => T): T {
  return authStorage.exit(() => internalAccess.exit(fn));
}

/**
 * Retrieves the authentication type of the current call.
 *
 * @return {AuthType | null | undefined} The authentication type if available; otherwise, null or undefined.
 */
export function currentAuthType(): AuthType | null | undefined {
  return authStorage.getStore()?.authType;
}

/**
 * Retrieves the authentication source of the current call.
 *
 * @return {AuthSource | null | undefined} The authentication source if available; otherwise, null or undefined.
 */
export function currentAuthSource(): AuthSource | null | undefined {
  return authStorage.getStore()?.authSource;
}

/**
 * Retrieves the API key the current user authenticated with.
 *
 * @return {T | null | undefined} The API key record, or null or undefined for another auth type.
 */
export function currentApiKey<T = unknown>(): T | null | undefined {
  return authStorage.getStore()?.apiKey as T | null | undefined;
}

/**
 * Sets the authenticated user of the current call, i.e. once a request is authenticated. Outside of an auth context
 * nothing is set.
 *
 * @param {Partial<AuthContext>} values - The values to set.
 */
export function setAuthContext(values: Partial<AuthContext>): void {
  const store = authStorage.getStore();
  if (store) {
    // Another user is checked again
    Object.assign(
      store,
      'authUser' in values ? { allTenantsAccess: undefined } : {},
      values
    );
  }
}

/**
 * Runs a function in a new auth context without an authenticated user, which {@link setAuthContext} then fills, i.e.
 * once per HTTP request.
 *
 * @param {Function} fn - The function to run.
 * @return {Object} The value returned by the function.
 */
export function runInAuthContext<T>(fn: () => T): T {
  return internalAccess.run(false, () =>
    authStorage.run(
      { authUser: null, authType: null, authSource: null, apiKey: null },
      fn
    )
  );
}

/**
 * Runs a function as the given user, so the resource policies apply to it the way they do to a request of that user,
 * i.e. in a queue worker or a scheduled job, even inside {@link withoutPolicies}. The previous auth context is restored
 * after the function.
 *
 * @example
 * await runAs(user, () => injectService('Order').query({}));
 *
 * @param {AuthUser | null} user - The user to run the function as, or null to run it without a user.
 * @param {Function} fn - The function to run.
 * @param {Partial<AuthContext>} [context={}] - The auth type and source of the user.
 * @return {Object} The value returned by the function.
 */
export function runAs<T>(
  user: AuthUser | null,
  fn: () => T,
  context: Partial<Omit<AuthContext, 'authUser'>> = {}
): T {
  return internalAccess.run(false, () =>
    authStorage.run(
      {
        authType: null,
        authSource: null,
        apiKey: null,
        ...context,
        authUser: user
      },
      fn
    )
  );
}

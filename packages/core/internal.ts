/**
 * The internals of the runtime the framework packages build on: the application context, the transaction scope, the
 * lifecycle of the services, the provider loading and the lease of a stored record. A module package may use them, but they can change in a minor
 * release, so it declares the `framework` range it supports.
 */
export { context } from './context';
export * from './context/transaction-scope';
export * from './context/resource-extensions';
export { LifecycleManager } from './app/lifecycle-manager';
export { loadProviders } from './app/load-providers';
export * from './utils/lease-util';

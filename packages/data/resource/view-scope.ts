import { AsyncLocalStorage } from 'node:async_hooks';
import { capitalize, ResourcePolicyConfig } from '@appweaver/common';
import { injectPolicy } from '@appweaver/core';

const viewStorage = new AsyncLocalStorage<string>();

/**
 * Runs a function as a call through a view of a model, i.e. by the routes of the view, so the services apply the
 * policy of the view (`createPolicy({ modelName, view })`) beside the one of the model.
 *
 * @param {string | undefined} view - The view, none to run the function as it is.
 * @param {Function} fn - The function.
 * @return {T} What the function returns.
 */
export function runInView<T>(view: string | undefined, fn: () => T): T {
  return view ? viewStorage.run(view, fn) : fn();
}

/**
 * The view the current call runs through, set by `runInView`.
 *
 * @return {string | undefined} The view, undefined outside of one.
 */
export function currentView(): string | undefined {
  return viewStorage.getStore();
}

/**
 * The policy of the view the current call runs through, for a model.
 *
 * @param {string} modelName - The model.
 * @return {ResourcePolicyConfig | undefined} The policy of the view, undefined outside of a view or without one.
 */
export function viewPolicy(
  modelName: string
): ResourcePolicyConfig | undefined {
  const view = currentView();
  return view
    ? injectPolicy(`${capitalize(modelName)}${capitalize(view)}`, false)
    : undefined;
}

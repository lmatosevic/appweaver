import { AsyncLocalStorage } from 'node:async_hooks';
import { capitalize, ResourcePolicyConfig } from '@appweaver/common';
import { injectPolicy } from '@appweaver/core';

const viewStorage = new AsyncLocalStorage<{
  modelName: string;
  view: string;
}>();

/**
 * Runs a function as a call through a view of a model, i.e. by the routes of the view, so the services of the model
 * apply the policy of the view (`createPolicy({ modelName, view })`) beside the one of the model. A call of another
 * model it makes runs outside of the view.
 *
 * @param {string} modelName - The model of the view.
 * @param {string | undefined} view - The view, none to run the function as it is.
 * @param {Function} fn - The function.
 * @return {T} What the function returns.
 */
export function runInView<T>(
  modelName: string,
  view: string | undefined,
  fn: () => T
): T {
  return view
    ? viewStorage.run({ modelName: capitalize(modelName), view }, fn)
    : fn();
}

/**
 * The view the current call of a model runs through, set by `runInView` for that model.
 *
 * @param {string} modelName - The model.
 * @return {string | undefined} The view, undefined outside of one or in the view of another model.
 */
export function currentView(modelName: string): string | undefined {
  const scope = viewStorage.getStore();
  return scope?.modelName === capitalize(modelName) ? scope.view : undefined;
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
  const view = currentView(modelName);
  return view
    ? injectPolicy(`${capitalize(modelName)}${capitalize(view)}`, false)
    : undefined;
}

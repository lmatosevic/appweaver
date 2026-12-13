import {
  capitalize,
  RelationField,
  RESOURCE_AUTH,
  RESOURCE_MODEL_EXTEND,
  ResourceId,
  ResourceModel,
  ResourceModelConfig
} from '@appweaver/common';
import {
  arePoliciesSkipped,
  currentTenantId,
  injectModel
} from '@appweaver/core';
import { tenancyConfig } from './tenancy-config';

/** The model of the tenants. */
export const TENANT_MODEL = 'Tenant';

/**
 * The relation a model belonging to a tenant gets, in its normalized form, unless it declares a `tenant` relation of
 * its own: no request writes or reads it, and a tenant holding records cannot be deleted.
 */
export const TENANT_RELATION: RelationField = {
  model: TENANT_MODEL,
  type: 'oneToMany',
  owner: true,
  required: false,
  onDelete: 'restrict',
  input: { type: 'none' },
  output: { type: 'none' }
};

/**
 * The `tenant` relation of a framework model whose records outlive their tenant, spread into its relations with the
 * tenancy on.
 *
 * @return {Object} The relation under its name, or nothing while the tenancy is off.
 */
export function keptTenantRelation(): Record<never, never> {
  return tenancyConfig.ENABLED
    ? { tenant: { ...TENANT_RELATION, onDelete: 'setNull' } }
    : {};
}

/**
 * Checks whether the records of a model belong to a tenant: the tenancy is on and the model is marked with
 * `tenant: true`, as the loader marks the models of the application.
 *
 * @param {ResourceModelConfig} [config] - The model configuration.
 * @return {boolean} True for a model whose records belong to a tenant.
 */
export function hasTenant(
  config?: Pick<ResourceModelConfig, 'name' | 'tenant'>
): boolean {
  return (
    tenancyConfig.ENABLED &&
    config?.tenant === true &&
    capitalize(config.name) !== TENANT_MODEL
  );
}

/**
 * Marks the models of the application as belonging to a tenant with the tenancy on, unless a model says itself
 * whether it does (`tenant`). With `tenancy.scopeByDefault` off only the auth model is marked: the tenant of a
 * request is the one of its user. The models of the modules belong to one only when marked.
 *
 * @param {ResourceModel[]} models - The models of the application.
 */
export function markTenantModels(models: ResourceModel[]): void {
  if (!tenancyConfig.ENABLED) {
    return;
  }
  for (const model of models) {
    if (
      model.config.tenant === undefined &&
      (tenancyConfig.SCOPE_BY_DEFAULT || model[RESOURCE_AUTH])
    ) {
      model[RESOURCE_MODEL_EXTEND]?.((base) => ({ ...base, tenant: true }));
    }
  }
}

/**
 * Checks whether the records of a loaded model belong to a tenant.
 *
 * @param {string} modelName - The name of the model.
 * @return {boolean} True for a model whose records belong to a tenant.
 */
export function isTenantScoped(modelName: string): boolean {
  return hasTenant(injectModel(modelName, false)?.config);
}

/**
 * The condition restricting the reads of a model to the records of the tenant of the current user, matching none for
 * a call without a user or for a user without a tenant.
 *
 * @param {string} modelName - The name of the model.
 * @return {Object | undefined} The condition in the native Prisma filter syntax, undefined for a model whose records
 * belong to no tenant.
 */
export function tenantRestriction(
  modelName: string
): Record<string, unknown> | undefined {
  if (!isTenantScoped(modelName)) {
    return undefined;
  }
  return { tenantId: currentTenantId() ?? { in: [] } };
}

/**
 * The filter of the records of a model the current call may reach, for the queries `ResourceService` does not make
 * itself (`service.client`, the Prisma client, raw SQL): the records of the tenant of the current user, none for a
 * user without a tenant, and every record for a call skipping the policies or a model whose records belong to no
 * tenant.
 *
 * @example
 * await db.employee.count({ where: { status: 'Active', ...tenantWhere('Employee') } });
 *
 * @param {string} modelName - The name of the model.
 * @return {Object} The condition in the native Prisma filter syntax, to spread into a `where`.
 */
export function tenantWhere<Id extends ResourceId = number>(
  modelName: string
): { tenantId?: Id | { in: Id[] } } {
  return arePoliciesSkipped() ? {} : (tenantRestriction(modelName) ?? {});
}

/**
 * The tenant of the written data of a model. A call the policies apply to creates the records of the tenant of its
 * user and never moves one to another tenant, whatever its data names. The application's own call names the tenant in
 * its data (`tenant: { id }`, `tenantId`, or `null` for none), a create without one inside a request taking the tenant
 * of its user.
 *
 * @param {string} modelName - The name of the model.
 * @param {'create'|'update'} action - The action writing the data.
 * @param {Object} [data] - The written data.
 * @return {Object} The data to merge over the written data, its undefined values removing their key.
 */
export function tenantWriteData(
  modelName: string,
  action: 'create' | 'update',
  data?: Record<string, any>
): Record<string, unknown> {
  if (!isTenantScoped(modelName)) {
    return {};
  }

  const tenantId = currentTenantId();
  const ofUser = tenantId === null ? undefined : { id: tenantId };

  if (!arePoliciesSkipped()) {
    return {
      tenant: action === 'create' ? ofUser : undefined,
      tenantId: undefined
    };
  }

  if (data?.tenantId !== undefined) {
    return {
      tenant: data.tenantId === null ? null : { id: data.tenantId },
      tenantId: undefined
    };
  }
  return action === 'create' && data?.tenant === undefined && ofUser
    ? { tenant: ofUser }
    : {};
}

/**
 * Maps the tenant {@link tenantWriteData} sets on the data of a record another model writes inline to the relation
 * action the database takes, since the relations of an inline record are mapped before its policies apply.
 *
 * @param {string} modelName - The name of the model of the inline record.
 * @param {Object} data - The data of the inline record.
 * @return {Object} The data, its tenant as a connect or a disconnect.
 */
export function tenantRelationAction(
  modelName: string,
  data: Record<string, any>
): Record<string, any> {
  const tenant = data.tenant;
  if (
    !isTenantScoped(modelName) ||
    !(tenant === null || tenant?.id !== undefined)
  ) {
    return data;
  }
  return {
    ...data,
    tenant: tenant === null ? { disconnect: true } : { connect: tenant }
  };
}

/**
 * Checks whether the current call may act on the records of a model: any call for a model whose records belong to no
 * tenant, else the application's own call or the request of a user of a tenant.
 *
 * @param {string} modelName - The name of the model.
 * @return {boolean} False for a request without a tenant acting on a model whose records belong to one.
 */
export function hasTenantAccess(modelName: string): boolean {
  return (
    !isTenantScoped(modelName) ||
    arePoliciesSkipped() ||
    currentTenantId() !== null
  );
}

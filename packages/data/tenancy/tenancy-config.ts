import { Type } from 'typebox';
import { defineConfig } from '@appweaver/common';

export const tenancyConfig = defineConfig('tenancy', {
  /** Enable the tenancy: the `Tenant` model, the `tenantId` column of the models of the application (unless a model
   * sets `tenant: false`), and the requests reading and writing the records of the tenant of their user only.
   * Default: `false`. */
  ENABLED: Type.Boolean({ default: false }),
  /** Whether a model of the application belongs to a tenant unless it sets `tenant: false`. With `false` only the
   * auth model and the models setting `tenant: true` do. Default: `true`. */
  SCOPE_BY_DEFAULT: Type.Boolean({ default: true }),
  /** The request header naming the tenant a user reading every tenant (`allTenantsAccess` of `createAuthService`) acts in.
   * Default: `'X-Tenant-Id'`. */
  HEADER_NAME: Type.String({ default: 'X-Tenant-Id' })
});

import { Type } from 'typebox';
import { defineConfig } from '@appweaver/common';

export const tenancyConfig = defineConfig('tenancy', {
  /** Enable the tenancy: the `Tenant` model, the `tenantId` column of the models of the application (unless a model
   * sets `tenant: false`), and the requests reading and writing the records of the tenant of their user only.
   * Default: `false`. */
  ENABLED: Type.Boolean({ default: false })
});

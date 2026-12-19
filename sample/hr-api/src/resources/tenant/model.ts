import { extendModel } from '@appweaver/data';

// A company is the Tenant of the framework (`tenancy.enabled`), extended with the fields of the application. Every
// other model of the application belongs to one: `weaver generate` gives them a `tenantId`
export default extendModel('Tenant', {
  scalars: {
    // Names the company in the URLs of a client
    slug: {
      type: 'string',
      required: false,
      unique: true,
      pattern: '^[a-z0-9]+(-[a-z0-9]+)*$',
      maxLength: 63,
      example: 'acme'
    }
  }
});

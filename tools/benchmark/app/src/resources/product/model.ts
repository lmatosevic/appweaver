import { createModel } from '@appweaver/data';

export default createModel({
  name: 'Product',
  scalars: {
    name: { type: 'string', minLength: 2, maxLength: 200 },
    slug: {
      type: 'string',
      unique: true,
      maxLength: 100,
      pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$'
    },
    sku: {
      type: 'string',
      unique: true,
      maxLength: 64,
      pattern: '^[A-Z0-9-]{4,64}$'
    },
    description: { type: 'string', required: false, maxLength: 2000 },
    price: { type: 'int', minimum: 0 },
    stock: { type: 'int', default: 0, minimum: 0 },
    status: {
      type: 'enum',
      values: ['Draft', 'Active', 'Archived'],
      default: 'Draft'
    },
    weightGrams: { type: 'int', required: false, minimum: 0 }
  },
  relations: {
    category: {
      model: 'Category',
      type: 'manyToOne',
      mappedBy: 'products',
      required: false,
      output: { type: 'always' }
    },
    brand: {
      model: 'Brand',
      type: 'manyToOne',
      mappedBy: 'products',
      required: false,
      output: { type: 'always' }
    }
  },
  index: [['categoryId', '+price'], '-createdAt']
});

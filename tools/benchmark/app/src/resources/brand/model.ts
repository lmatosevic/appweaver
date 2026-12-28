import { createModel } from '@appweaver/data';

export default createModel({
  name: 'Brand',
  scalars: {
    name: { type: 'string', maxLength: 100 },
    slug: { type: 'string', unique: true, maxLength: 100 }
  },
  relations: {
    products: {
      model: 'Product',
      type: 'oneToMany',
      mappedBy: 'brand',
      required: false,
      input: { type: 'none' },
      output: { type: 'none' }
    }
  }
});

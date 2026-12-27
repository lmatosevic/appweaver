import { createModel } from '@appweaver/data';

export default createModel({
  name: 'Category',
  scalars: {
    name: { type: 'string', maxLength: 100 },
    slug: { type: 'string', unique: true, maxLength: 100 }
  },
  relations: {
    products: {
      model: 'Product',
      type: 'oneToMany',
      mappedBy: 'category',
      required: false,
      input: { type: 'none' },
      output: { type: 'none' }
    }
  }
});

import { createService } from '@appweaver/data';

export default createService({
  modelName: 'Product',
  textSearch: {
    OR: {
      name: { contains: '{input}' },
      description: { contains: '{input}' }
    }
  }
});

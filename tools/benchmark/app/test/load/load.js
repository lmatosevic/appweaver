// The product catalog of the benchmarks, in the format of the load definitions of the samples
// (docs/contributing/load-tests.md), so the seeder of tools/load fills it
const slug = (random) => `bench-${random.token()}`;

const product = (c) => {
  const name = slug(c.random);
  return {
    name: 'Benchmark product',
    slug: name,
    sku: name.toUpperCase(),
    description: 'A product written by the benchmark, removed once it ends.',
    price: c.random.int(199, 99_999),
    stock: c.random.int(0, 500),
    status: 'Active',
    category: c.random.pick(c.categories)
  };
};

module.exports = ({ resourceScenarios, collectIds }) => ({
  database: process.env.DATABASE_TYPE,
  port: 5050,
  auth: 'login',

  seed: {
    model: 'product',
    prepare: async ({ ids }) => ({ categories: await ids('category'), brands: await ids('brand') }),
    row: ({ index, runId, refs, random }) => {
      const createdAt = random.date(365);
      return {
        name: random.sentence(random.int(2, 5)),
        slug: `load-${runId}-${index}`,
        sku: `LOAD-${runId}-${index}`,
        description: random.paragraph(4),
        price: random.int(199, 99_999),
        stock: random.int(0, 500),
        status: random.pick(['Active', 'Active', 'Active', 'Draft', 'Archived']),
        weightGrams: random.int(50, 20_000),
        categoryId: random.pick(refs.categories),
        brandId: random.pick(refs.brands),
        createdAt,
        updatedAt: createdAt
      };
    }
  },

  prepare: async (api) => {
    const categories = await api.post('/api/categories/query', { size: 100, totalCount: false }, { auth: false });
    return {
      ids: await collectIds(api, '/api/products'),
      categories: categories.items.map((category) => category.id)
    };
  },

  scenarios: [
    ...resourceScenarios({
      path: '/api/products',
      bust: 'sku',
      findId: (c) => c.random.pick(c.ids),
      filterSort: (c) => ({ filter: { category: c.random.pick(c.categories) }, sort: ['price'] }),
      filterSortDescription: '`query`, `category` sorted by `price` (indexed)',
      textSearch: true,
      relationFilter: (c) => ({ category: { slug: `category-${c.random.int(0, 19)}` } }),
      relationFilterDescription: '`query`, by the slug of the category',
      aggregate: { select: { price: { avg: true, min: true, max: true }, stock: { sum: true } } }
    }),
    {
      name: 'create',
      description: '`create`, one product',
      method: 'POST',
      path: '/api/products',
      auth: true,
      body: product
    },
    {
      name: 'update',
      description: '`update` by ID, two fields',
      method: 'PATCH',
      path: (c) => `/api/products/${c.random.pick(c.ids)}`,
      auth: true,
      body: (c) => ({ price: c.random.int(199, 99_999), stock: c.random.int(0, 500) })
    },
    {
      name: 'bulk-create',
      description: '`bulkCreate`, 50 products in a request',
      method: 'POST',
      path: '/api/products/bulk',
      auth: true,
      body: (c) => Array.from({ length: 50 }, () => product(c))
    }
  ]
});

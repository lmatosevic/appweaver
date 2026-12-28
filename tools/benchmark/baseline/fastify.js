// The ceiling of the HTTP layer: a bare Fastify answering the static JSON of a product, without validation,
// authentication or database.
const fastify = require('fastify');

const app = fastify();
const product = {
  id: 1,
  name: 'Benchmark product',
  slug: 'benchmark-product',
  sku: 'BENCHMARK-PRODUCT',
  price: 12_999,
  stock: 42,
  status: 'Active',
  description: 'A static product of the benchmark. '.repeat(8),
  category: { id: 1, name: 'Benchmark category', slug: 'category-1' },
  brand: { id: 1, name: 'Benchmark brand', slug: 'brand-1' }
};

app.get('/health/ready', async () => ({ status: 'ok' }));
app.get('/api/products/:id', async () => product);

app.listen({ port: Number(process.env.SERVER_PORT) });

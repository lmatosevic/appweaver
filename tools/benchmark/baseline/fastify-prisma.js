// The same `find` and `query` routes as the benchmark application, written by hand: Fastify with the JSON schemas of
// the requests and the responses, and the Prisma client of the application, running the same SQL statements. It has no
// authentication, policies, cache, events or security headers, so the difference is the cost of the framework.
const path = require('path');
const fastify = require('fastify');
const { PrismaPg } = require('@prisma/adapter-pg');
const { PrismaClient } = require(path.join(__dirname, '../app/dist/database/postgresql/client/client.js'));

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
const app = fastify();

const string = { type: 'string' };
const integer = { type: 'integer' };
const nullable = (schema) => ({ ...schema, nullable: true });
const dates = {
  createdAt: { type: 'string', format: 'date-time' },
  updatedAt: { type: 'string', format: 'date-time' }
};
const related = nullable({
  type: 'object',
  properties: { id: integer, name: string, slug: string, ...dates, createdById: nullable(integer) }
});
const product = {
  type: 'object',
  properties: {
    id: integer,
    name: string,
    slug: string,
    sku: string,
    price: integer,
    stock: integer,
    status: string,
    ...dates,
    description: nullable(string),
    weightGrams: nullable(integer),
    createdById: nullable(integer),
    category: related,
    brand: related
  }
};
const include = { category: true, brand: true };

app.get('/health/ready', async () => ({ status: 'ok' }));

app.get(
  '/api/products/:id',
  { schema: { params: { type: 'object', properties: { id: integer } }, response: { 200: product } } },
  async (request, reply) => {
    const record = await db.product.findUnique({ where: { id: request.params.id }, include });
    return record ?? reply.code(404).send({ message: 'Not found' });
  }
);

app.post(
  '/api/products/query',
  {
    schema: {
      body: {
        type: 'object',
        properties: {
          filter: { type: 'object', properties: { sku: { type: 'object', properties: { _ne: string } } } },
          page: { type: 'integer', minimum: 1, default: 1 },
          size: { type: 'integer', minimum: 1, maximum: 100, default: 50 }
        }
      },
      response: {
        200: {
          type: 'object',
          properties: { resultCount: integer, items: { type: 'array', items: product }, hasMore: { type: 'boolean' } }
        }
      }
    }
  },
  async (request) => {
    const { filter, page, size } = request.body;
    const rows = await db.product.findMany({
      where: filter?.sku ? { sku: { not: filter.sku._ne } } : {},
      include,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: (page - 1) * size,
      take: size + 1
    });
    const items = rows.slice(0, size);
    return { resultCount: items.length, items, hasMore: rows.length > size };
  }
);

app.listen({ port: Number(process.env.SERVER_PORT) });

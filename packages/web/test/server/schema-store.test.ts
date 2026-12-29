import Fastify, { FastifyInstance } from 'fastify';
import fastifyPlugin from 'fastify-plugin';
import { sharedSchemaStore } from '../../server/schema-store';

type Store = {
  add(schema: unknown): void;
  getSchema(id: string): any;
  getSchemas(): Record<string, any>;
};

const bucket = (): ((parent?: Record<string, unknown>) => Store) =>
  sharedSchemaStore();

const user = () => ({
  $id: 'User',
  type: 'object',
  properties: { name: { type: 'string' }, tags: { enum: ['a', 'b'] } }
});

describe('schema-store', () => {
  describe('sharedSchemaStore', () => {
    test('stores a copy of an added schema', () => {
      const store = bucket()();
      const schema = user();

      store.add(schema);
      schema.properties.name.type = 'number';

      expect(store.getSchema('User')).not.toBe(schema);
      expect(store.getSchema('User').properties.name.type).toBe('string');
      expect(store.getSchema('User').properties.tags.enum).toEqual(['a', 'b']);
      expect(store.getSchema('Other')).toBeUndefined();
    });

    test('copies the dates and the inherited properties', () => {
      const store = bucket()();
      const since = new Date(0);

      store.add(
        Object.assign(Object.create({ type: 'string' }), {
          $id: 'Since',
          default: since,
          nullable: null
        })
      );

      const copy = store.getSchema('Since');
      expect(copy).toEqual({
        $id: 'Since',
        type: 'string',
        default: since,
        nullable: null
      });
      expect(copy.default).not.toBe(since);
    });

    test('shares the copy of a schema added to several stores', () => {
      const build = bucket();
      const schema = user();
      const first = build();
      const second = build();

      first.add(schema);
      second.add(schema);

      expect(second.getSchema('User')).toBe(first.getSchema('User'));
    });

    test('shares the copy of a schema with symbols, dates and a prototype', () => {
      const build = bucket();
      const schema = Object.assign(Object.create({ type: 'string' }), {
        $id: 'Since',
        default: new Date(0),
        examples: [new Date(1)],
        [Symbol('mark')]: true
      });
      const first = build();
      const second = build();

      first.add(schema);
      second.add(schema);

      expect(second.getSchema('Since')).toBe(first.getSchema('Since'));
    });

    test.each<[string, (schema: any) => void]>([
      ['a changed value', (s) => (s.properties.name.type = 'number')],
      ['an added property', (s) => (s.properties.age = { type: 'number' })],
      ['a removed property', (s) => delete s.properties.name],
      ['a longer list', (s) => s.properties.tags.enum.push('c')],
      ['a list made a value', (s) => (s.properties.tags.enum = 'a')],
      ['a value made a list', (s) => (s.type = ['object'])],
      ['an object made a value', (s) => (s.properties.name = true)],
      ['a value made an object', (s) => (s.type = { const: 1 })],
      ['a changed date', (s) => (s.since = new Date(1))],
      ['a date made an object', (s) => (s.since = {})],
      ['an object made a date', (s) => (s.properties = new Date(0))]
    ])('copies a schema again after %s', (_change, change) => {
      const build = bucket();
      const schema = { ...user(), since: new Date(0) };
      const first = build();
      const second = build();

      first.add(schema);
      const before = structuredClone(first.getSchema('User'));
      change(schema);
      second.add(schema);

      expect(second.getSchema('User')).not.toBe(first.getSchema('User'));
      expect(second.getSchema('User')).toEqual(schema);
      expect(first.getSchema('User')).toEqual(before);
    });

    test('copies a schema again once its id has changed', () => {
      const build = bucket();
      const schema = user();
      const first = build();
      const second = build();

      first.add(schema);
      schema.$id = 'Renamed';
      second.add(schema);

      expect(first.getSchema('User').$id).toBe('User');
      expect(second.getSchema('Renamed').$id).toBe('Renamed');
      expect(second.getSchema('User')).toBeUndefined();
    });

    test('shares no copy between two servers', () => {
      const schema = user();
      const first = bucket()();
      const second = bucket()();

      first.add(schema);
      second.add(schema);

      expect(second.getSchema('User')).not.toBe(first.getSchema('User'));
    });

    test('starts from the schemas of the parent, keeping its own from it', () => {
      const build = bucket();
      const parent = build();
      parent.add(user());
      const child = build(parent.getSchemas());

      child.add({ $id: 'Own', type: 'string' });

      expect(child.getSchema('User')).toBe(parent.getSchema('User'));
      expect(Object.keys(child.getSchemas())).toEqual(['User', 'Own']);
      expect(Object.keys(parent.getSchemas())).toEqual(['User']);
    });

    test('returns a copy of its schema map', () => {
      const store = bucket()();
      store.add(user());

      delete store.getSchemas().User;

      expect(store.getSchema('User')).toBeDefined();
    });

    test('rejects a schema without an id', () => {
      expect(() => bucket()().add({ type: 'string' })).toThrow(
        expect.objectContaining({ code: 'FST_ERR_SCH_MISSING_ID' })
      );
    });

    test('rejects an id already taken', () => {
      const store = bucket()();
      store.add(user());

      expect(() => store.add(user())).toThrow(
        expect.objectContaining({
          code: 'FST_ERR_SCH_ALREADY_PRESENT',
          message: "Schema with id 'User' already declared!"
        })
      );
    });

    test.each(['isFluentSchema', 'isFluentJSONSchema'])(
      'stores the value of a fluent schema marked by %s',
      (mark) => {
        const store = bucket()();

        store.add({ [mark]: true, valueOf: user });

        expect(store.getSchema('User')).toEqual(user());
      }
    );

    test('stores the value of a fluent schema marked by its symbol', () => {
      const store = bucket()();

      store.add({
        [Symbol.for('fluent-schema-object')]: true,
        valueOf: user
      });

      expect(store.getSchema('User')).toEqual(user());
    });

    test('gives every context of a server the same schema', async () => {
      const server = Fastify({
        schemaController: { bucket: sharedSchemaStore() }
      });
      const seen: unknown[] = [];
      const collect = async (context: FastifyInstance) => {
        context.addHook('onReady', async () => {
          seen.push(context.getSchema('User'));
        });
      };
      // The first context exists before the schema is added, the second after
      server.register(collect);
      server.register(
        fastifyPlugin(async (root) => void root.addSchema(user()))
      );
      server.register(collect);
      server.register(async (context) => {
        context.addSchema({ $id: 'Own', type: 'string' });
      });
      await server.ready();

      expect(seen).toEqual([
        server.getSchema('User'),
        server.getSchema('User')
      ]);
      expect(seen[0]).toBe(seen[1]);
      expect(seen[0]).toBe(server.getSchema('User'));
      expect(server.getSchema('Own')).toBeUndefined();
      await server.close();
    });
  });
});

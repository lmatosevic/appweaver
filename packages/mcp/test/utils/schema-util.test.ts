import { Type } from 'typebox';
import { Value } from 'typebox/value';
import { closeSchema, toJsonSchema } from '../../utils/schema-util';

describe('schema-util', () => {
  describe('toJsonSchema', () => {
    test('inlines the references of the $defs, without the TypeBox keywords', () => {
      const schema = {
        $ref: 'Book',
        $defs: {
          Book: {
            $id: 'Book',
            type: 'object',
            properties: {
              title: { type: 'string', example: 'Dune' },
              pages: { type: 'integer', nullable: true },
              author: { $ref: '#/$defs/Author', description: 'The author' }
            }
          },
          Author: {
            $id: 'Author',
            type: 'object',
            properties: { name: { type: 'string' } }
          }
        }
      };

      expect(toJsonSchema(schema as never)).toEqual({
        type: 'object',
        properties: {
          title: { type: 'string' },
          pages: { type: ['integer', 'null'] },
          author: {
            type: 'object',
            properties: { name: { type: 'string' } },
            description: 'The author'
          }
        }
      });
    });

    test('leaves an unknown or a cyclic reference open', () => {
      const cyclic = {
        $ref: 'Node',
        $defs: {
          Node: {
            type: 'object',
            properties: { next: { $ref: 'Node' } }
          }
        }
      };

      expect(toJsonSchema({ $ref: 'Missing' })).toEqual({});
      expect(
        JSON.stringify(toJsonSchema(cyclic as never)).match(/next/g)
      ).toHaveLength(4);
    });

    test('keeps a plain schema', () => {
      expect(toJsonSchema(Type.Array(Type.Integer()))).toEqual({
        type: 'array',
        items: { type: 'integer' }
      });
    });
  });

  describe('closeSchema', () => {
    test('refuses the properties an object does not declare, at every depth and in the $defs', () => {
      const schema = Type.Object({
        filter: Type.Optional(Type.Object({ title: Type.String() })),
        items: Type.Optional(Type.Array(Type.Object({ id: Type.Integer() }))),
        either: Type.Optional(
          Type.Union([Type.String(), Type.Object({ _eq: Type.String() })])
        ),
        ref: Type.Optional(Type.Ref('Author'))
      });
      const withDefs = {
        ...schema,
        $defs: {
          Author: { type: 'object', properties: { name: { type: 'string' } } }
        }
      };
      const closed = closeSchema(withDefs);

      expect(closed).toBe(closeSchema(withDefs as never));
      expect(withDefs).not.toHaveProperty('additionalProperties');
      expect(Value.Check(closed, { filter: { title: 'a' } })).toBe(true);
      for (const value of [
        { other: 1 },
        { filter: { title: 'a', secret: 'b' } },
        { items: [{ id: 1, x: 2 }] },
        { either: { _eq: 'a', _ne: 'b' } },
        { ref: { name: 'a', email: 'b' } }
      ]) {
        expect(Value.Check(closed, value)).toBe(false);
      }
    });

    test('keeps open an object allowing more properties, a record and the members of an allOf', () => {
      const closed = closeSchema(
        Type.Object({
          open: Type.Object({}, { additionalProperties: true }),
          record: Type.Record(Type.String(), Type.Integer()),
          both: Type.Intersect([
            Type.Object({ a: Type.Integer() }),
            Type.Object({ b: Type.Integer() })
          ])
        })
      );

      expect(
        Value.Check(closed, {
          open: { any: 1 },
          record: { any: 1 },
          both: { a: 1, b: 2 }
        })
      ).toBe(true);
    });
  });
});

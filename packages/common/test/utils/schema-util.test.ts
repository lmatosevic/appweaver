import { Type } from 'typebox';
import { Value } from 'typebox/value';
import {
  AnyJson,
  Composite,
  convertValue,
  EnumType,
  Nullable,
  NullType,
  schemaNode as node,
  StringDate,
  StringEnum
} from '../../utils/schema-util';

describe('schema-util', () => {
  describe('convertValue', () => {
    const schema = Type.Object({
      text: Type.Optional(Type.String()),
      count: Type.Optional(Type.Number()),
      enabled: Type.Optional(Type.Boolean()),
      origins: Type.Optional(Type.Array(Type.String())),
      nested: Type.Optional(Type.Object({ size: Type.Integer() }))
    });

    test('converts the strings to the types of the schema', () => {
      expect(
        convertValue(schema, {
          count: '5',
          enabled: 'true',
          origins: 'a',
          nested: { size: '2' }
        })
      ).toEqual({
        count: 5,
        enabled: true,
        origins: ['a'],
        nested: { size: 2 }
      });
    });

    test('keeps the null and empty values for the check to reject', () => {
      const value = {
        text: null,
        count: '',
        enabled: '',
        origins: [null, 'https://app.test'],
        nested: { size: null }
      };

      const converted = convertValue(schema, value);

      expect(converted).toEqual(value);
      expect(Value.Check(schema, converted)).toBe(false);
    });

    test('leaves the value it converts unchanged', () => {
      const value = { count: '5' };

      convertValue(schema, value);

      expect(value).toEqual({ count: '5' });
    });
  });

  describe('StringEnum', () => {
    test('builds a string schema with the object values as the enum', () => {
      const schema = StringEnum({ Draft: 'draft', Published: 'published' });
      expect(node(schema).type).toBe('string');
      expect(node(schema).enum).toEqual(['draft', 'published']);
      expect(Value.Check(schema, 'draft')).toBe(true);
      expect(Value.Check(schema, 'archived')).toBe(false);
    });

    test('supports a real enum as the source', () => {
      enum Status {
        On = 'on',
        Off = 'off'
      }
      expect(node(StringEnum(Status)).enum).toEqual(['on', 'off']);
    });

    test('merges additional string options', () => {
      const schema = StringEnum(
        { A: 'a' },
        { description: 'status', default: 'a' }
      );
      expect(node(schema).description).toBe('status');
      expect(node(schema).default).toBe('a');
    });

    test('produces an empty enum for an empty object', () => {
      expect(node(StringEnum({})).enum).toEqual([]);
    });
  });

  describe('StringDate', () => {
    test('builds a date-time formatted string schema', () => {
      const schema = StringDate();
      expect(node(schema).type).toBe('string');
      expect(node(schema).format).toBe('date-time');
      expect(node(schema).example).toBeDefined();
    });

    test('allows overriding the defaults', () => {
      const schema = StringDate({ example: '2020-01-01T00:00:00.000Z' });
      expect(node(schema).example).toBe('2020-01-01T00:00:00.000Z');
    });
  });

  describe('AnyJson', () => {
    test('accepts any value', () => {
      const schema = AnyJson();
      expect(Value.Check(schema, { a: 1 })).toBe(true);
      expect(Value.Check(schema, [1, 2])).toBe(true);
      expect(Value.Check(schema, 'text')).toBe(true);
      expect(Value.Check(schema, null)).toBe(true);
    });

    test('uses an empty object as the default example', () => {
      expect(node(AnyJson()).example).toEqual({});
    });

    test('allows overriding the example', () => {
      expect(node(AnyJson({ example: { key: 'value' } })).example).toEqual({
        key: 'value'
      });
    });
  });

  describe('Nullable', () => {
    test('marks a plain schema as optional and nullable', () => {
      const schema = Nullable(Type.String());
      expect(Type.IsOptional(schema)).toBe(true);
      expect(node(schema).nullable).toBe(true);
      expect(node(schema).type).toBe('string');
    });

    test('keeps the original schema options', () => {
      const schema = Nullable(Type.String({ maxLength: 10 }));
      expect(node(schema).maxLength).toBe(10);
    });

    test('lists null among the values of an enum, once', () => {
      const schema = Nullable(StringEnum({ a: 'a', b: 'b' }));

      expect(node(schema)).toMatchObject({
        type: 'string',
        nullable: true,
        enum: ['a', 'b', null]
      });
      expect(node(Nullable(schema)).enum).toEqual(['a', 'b', null]);
    });

    test('builds a union for a union schema', () => {
      const schema = Nullable(Type.Union([Type.String(), Type.Number()]));
      expect(node(schema).anyOf).toHaveLength(2);
      expect(Value.Check(schema, null)).toBe(true);
      expect(Value.Check(schema, 'text')).toBe(true);
    });

    test('builds a union for an any schema', () => {
      const schema = Nullable(Type.Any());
      expect(node(schema).anyOf).toBeDefined();
    });

    test('keeps a wrapped schema hidden', () => {
      expect(node(Nullable(Type.Any({ hidden: true }))).hidden).toBe(true);
      expect(node(Nullable(Type.String({ hidden: true }))).hidden).toBe(true);
      expect(node(Nullable(Type.Any())).hidden).toBeUndefined();
    });

    test('builds a union for a ref schema', () => {
      const schema = Nullable(Type.Ref('User'));
      expect(node(schema).anyOf).toBeDefined();
    });

    test('does not mutate the wrapped schema', () => {
      const inner = Type.String();
      Nullable(inner);
      expect(node(inner).nullable).toBeUndefined();
    });
  });

  describe('EnumType', () => {
    test('builds an enum accepting the given values', () => {
      const schema = EnumType(['draft', 'published']);
      expect(Value.Check(schema, 'draft')).toBe(true);
      expect(Value.Check(schema, 'published')).toBe(true);
      expect(Value.Check(schema, 'archived')).toBe(false);
    });

    test('accepts nothing when no values are given', () => {
      expect(Value.Check(EnumType(), 'anything')).toBe(false);
      expect(Value.Check(EnumType([]), 'anything')).toBe(false);
    });
  });

  describe('Composite', () => {
    test('merges the properties of the objects with the given options only', () => {
      const schema = Composite(
        [
          Type.Object(
            { a: Type.String(), b: Type.Optional(Type.Number()) },
            { $id: 'A', additionalProperties: false }
          ),
          Type.Object({ c: Type.Boolean() })
        ],
        { $id: 'C' }
      );

      expect(node(schema).$id).toBe('C');
      expect(node(schema).additionalProperties).toBeUndefined();
      expect(Object.keys(node(schema).properties)).toEqual(['a', 'b', 'c']);
      expect(node(schema).required).toEqual(['a', 'c']);
      expect(Value.Check(schema, { a: 'x', c: true })).toBe(true);
    });

    test('drops the options of a single object', () => {
      const schema = Composite([
        Type.Object({ a: Type.String() }, { additionalProperties: false })
      ]);

      expect(node(schema).additionalProperties).toBeUndefined();
    });
  });

  describe('NullType', () => {
    test('accepts the wrapped type and null', () => {
      const schema = NullType(Type.String());
      expect(Value.Check(schema, 'text')).toBe(true);
      expect(Value.Check(schema, null)).toBe(true);
      expect(Value.Check(schema, 1)).toBe(false);
    });

    test('is optional', () => {
      expect(Type.IsOptional(NullType(Type.String()))).toBe(true);
    });

    test('works with object schemas', () => {
      const schema = NullType(Type.Object({ id: Type.String() }));
      expect(Value.Check(schema, { id: 'a' })).toBe(true);
      expect(Value.Check(schema, null)).toBe(true);
    });
  });
});

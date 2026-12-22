import {
  annotationDocs,
  componentReference,
  isComponentReference,
  isReference,
  SchemaContext,
  SchemaConverter,
  schemaDocs
} from '../../../generators/types/schema-converter';
import { inline, printType } from '../../../generators/types/type-node';
import { TypeRegistry } from '../../../generators/types/type-registry';
import {
  OpenApiDocument,
  OpenApiSchema,
  OpenApiSchemaNode
} from '../../../types';

const schemas: Record<string, OpenApiSchemaNode> = {
  'def-1': { title: 'Post', type: 'object' },
  Pet: {
    type: 'object',
    required: ['id'],
    properties: {
      id: { type: 'string' },
      tag: { type: 'string' },
      parent: { $ref: '#/components/schemas/Pet/properties/parent' }
    }
  },
  Alias: { $ref: '#/components/schemas/Pet' },
  Loop: { $ref: '#/components/schemas/Loop' }
};

const createConverter = () => {
  const document = { components: { schemas } } as unknown as OpenApiDocument;
  const registry = new TypeRegistry(document, []);
  return { registry, converter: new SchemaConverter(document, registry) };
};

const convert = (
  schema: OpenApiSchemaNode | undefined,
  context: SchemaContext = { path: 'Test' }
) =>
  printType(inline(createConverter().converter.convert(schema, context)), {
    comments: false
  });

const pet = { $ref: '#/components/schemas/Pet' };
const a: OpenApiSchema = {
  type: 'object',
  required: ['a'],
  properties: { a: { type: 'string' } }
};
const b: OpenApiSchema = {
  type: 'object',
  properties: { b: { type: 'integer' } }
};

describe('schema-converter', () => {
  describe('convert', () => {
    test.each<[OpenApiSchemaNode | undefined, string]>([
      [undefined, 'unknown'],
      [true, 'unknown'],
      [false, 'never'],
      [{}, 'unknown'],
      [{ type: 'string' }, 'string'],
      [{ type: 'string', format: 'binary' }, 'string'],
      [{ type: 'integer' }, 'number'],
      [{ type: 'number' }, 'number'],
      [{ type: 'boolean' }, 'boolean'],
      [{ type: 'null' }, 'null'],
      [{ type: 'void' }, 'void'],
      [{ type: 'undefined' }, 'undefined'],
      [{ type: ['string', 'null'] }, 'string | null'],
      [{ type: 'string', nullable: true }, 'string | null'],
      [{ const: 'a' }, '"a"'],
      [{ const: null }, 'null'],
      [{ enum: ['a', null] }, '"a" | null'],
      [{ enum: ['a', null], nullable: true }, '"a" | null'],
      [{ enum: [true] }, 'true'],
      [{ enum: [] }, 'never'],
      [{ enum: ['a'], nullable: true }, 'Test | null']
    ])('converts %j to %s', (schema, type) => {
      expect(convert(schema)).toBe(type);
    });

    test.each<[OpenApiSchemaNode, string]>([
      [{ type: 'array' }, 'unknown[]'],
      [{ type: 'array', items: { type: 'string' } }, 'string[]'],
      [{ items: { type: 'string' } }, 'string[]'],
      [
        {
          type: 'array',
          items: { anyOf: [{ type: 'string' }, { type: 'integer' }] }
        },
        '(string | number)[]'
      ],
      [
        { prefixItems: [{ type: 'string' }, { type: 'number' }] },
        '[string, number]'
      ],
      [{ type: 'array', items: [{ type: 'string' }] }, '[string]']
    ])('converts the array %j to %s', (schema, type) => {
      expect(convert(schema)).toBe(type);
    });

    test.each<[OpenApiSchemaNode, string]>([
      [a, '{ a: string; }'],
      [
        { properties: { a: { type: 'string', readOnly: true } } },
        '{ readonly a?: string; }'
      ],
      [{ type: 'object' }, 'Record<string, unknown>'],
      [
        { type: 'object', additionalProperties: false },
        'Record<string, unknown>'
      ],
      [{ additionalProperties: true }, '{ [key: string]: unknown; }'],
      [
        { patternProperties: { '^x': { type: 'number' } } },
        '{ [key: string]: number; }'
      ],
      [
        { ...a, additionalProperties: { type: 'string' } },
        '{ a: string; } & { [key: string]: string; }'
      ]
    ])('converts the object %j to %s', (schema, type) => {
      expect(convert(schema)).toBe(type);
    });

    test.each<[OpenApiSchemaNode, string]>([
      [{ allOf: [a, b] }, '{ a: string; } & { b?: number; }'],
      [{ allOf: [a], required: ['b'] }, '{ a: string; }'],
      [{ allOf: [b], required: ['b'] }, '{ b: number; }'],
      [{ allOf: [true, a] }, '{ a: string; }'],
      [
        { oneOf: [{ type: 'string' }, { type: 'boolean' }] },
        'string | boolean'
      ],
      [{ type: 'object', anyOf: [a, b] }, '{ a: string; } | { b?: number; }'],
      [{ ...a, anyOf: [{ required: ['a'] }, {}] }, '{ a: string; }'],
      [
        { ...a, oneOf: [b, { type: 'null' }] },
        '{ a: string; } & ({ b?: number; } | null)'
      ]
    ])('composes %j to %s', (schema, type) => {
      expect(convert(schema)).toBe(type);
    });

    test('names an enum after its path, and writes it inline without one', () => {
      const schema: OpenApiSchema = {
        properties: { kind: { anyOf: [{ enum: ['a', 1] }] } }
      };

      expect(convert(schema)).toBe('{ kind?: TestKindAnyOf0; }');
      expect(convert(schema, {})).toBe('{ kind?: "a" | 1; }');
    });

    test('types the binary strings of an upload as files', () => {
      const file = { type: 'string', format: 'binary' };

      expect(convert(file, { upload: true })).toBe('File');
      expect(convert({ type: 'array', items: file }, { upload: true })).toBe(
        'File[]'
      );
      expect(convert({ type: 'string' }, { upload: true })).toBe('string');
    });

    test('types a closed object without properties as an empty one', () => {
      expect(convert({ type: 'object' }, { closed: true })).toBe(
        'Record<string, never>'
      );
    });
  });

  describe('references', () => {
    test('refers to a schema by its name, or by its key without one', () => {
      expect(convert({ $ref: '#/components/schemas/def-1' })).toBe('Post');
      expect(convert(pet)).toBe('components["schemas"]["Pet"]');
    });

    test('converts in place a reference to a part of a schema', () => {
      expect(convert({ $ref: '#/components/schemas/Pet/properties/id' })).toBe(
        'string'
      );
    });

    test('stops at a schema referring to itself in place', () => {
      expect(
        convert({ $ref: '#/components/schemas/Pet/properties/parent' })
      ).toBe('unknown');
    });

    test('marks the properties an allOf requires of a referred schema', () => {
      const { converter } = createConverter();
      const print = (required: string[]) =>
        printType(converter.convert({ allOf: [pet], required }, {}), {
          comments: false
        });

      expect(print(['id', 'other'])).toBe('components["schemas"]["Pet"]');
      expect(converter.helperDeclaration()).toBeUndefined();
      expect(print(['tag'])).toBe(
        'WithRequired<components["schemas"]["Pet"], "tag">'
      );
      expect(converter.helperDeclaration()).toBe(
        'type WithRequired<T, K extends keyof T> = T & { [P in K]-?: T[P] };'
      );
    });

    test('fails on a reference to another file, to nothing or to itself', () => {
      const { converter } = createConverter();

      expect(() => convert({ $ref: 'pets.yaml#/Pet' })).toThrow(
        'The reference pets.yaml#/Pet is to another file.'
      );
      expect(() => convert({ $ref: '#/components/schemas/No/x' })).toThrow(
        'The reference #/components/schemas/No/x is to nothing in the schema.'
      );
      expect(() =>
        converter.resolve({ $ref: '#/components/schemas/Loop' })
      ).toThrow('The reference #/components/schemas/Loop refers to itself.');
    });
  });

  describe('resolve', () => {
    test('follows the references to the part', () => {
      const { converter } = createConverter();

      expect(converter.resolve({ $ref: '#/components/schemas/Alias' })).toBe(
        schemas.Pet
      );
      expect(converter.resolve(a)).toBe(a);
    });
  });

  describe('convertPart', () => {
    test('refers to a component, and converts anything else', () => {
      const { converter } = createConverter();
      const print = (part: object) =>
        printType(
          converter.convertPart(part, (resolved) =>
            converter.convert(resolved as OpenApiSchema, {})
          ),
          { comments: false }
        );

      expect(print(pet)).toBe('components["schemas"]["Pet"]');
      expect(print({ $ref: '#/components/schemas/Pet/properties/id' })).toBe(
        'string'
      );
    });
  });

  describe('isReference', () => {
    test('tells a reference from another part', () => {
      expect(isReference(pet)).toBe(true);
      expect(isReference(a)).toBe(false);
      expect(isReference(undefined)).toBe(false);
    });
  });

  describe('isComponentReference', () => {
    test('tells a reference to a component from one to a part of it', () => {
      expect(isComponentReference(pet)).toBe(true);
      expect(isComponentReference({ $ref: `${pet.$ref}/properties/id` })).toBe(
        false
      );
      expect(isComponentReference(a)).toBe(false);
    });
  });

  describe('componentReference', () => {
    test('reads the component by its decoded path', () => {
      expect(
        printType(componentReference('#/components/headers/a~1b%20c'), {
          comments: false
        })
      ).toBe('components["headers"]["a/b c"]');
    });
  });

  describe('schemaDocs', () => {
    test('lists the constraints, then the annotations', () => {
      expect(
        schemaDocs({
          type: ['string', 'null'],
          title: 'Status',
          description: 'The status',
          minLength: 1,
          pattern: '^a',
          format: 'uuid',
          enum: ['a']
        })
      ).toEqual([
        '@minLength 1',
        '@pattern ^a',
        '@format uuid',
        'Status',
        '@description The status',
        '@enum {string|null}'
      ]);
      expect(schemaDocs({ enum: ['a'], nullable: true })).toEqual([
        '@enum {unknown|null}'
      ]);
      expect(schemaDocs({ const: 1 })).toEqual(['@constant']);
      expect(schemaDocs(true)).toEqual([]);
    });
  });

  describe('annotationDocs', () => {
    test('writes the values of the tags', () => {
      expect(
        annotationDocs({
          summary: 'Find a post',
          description: '',
          deprecated: true,
          default: false,
          example: { a: 1 },
          examples: ['b']
        })
      ).toEqual([
        'Find a post',
        '@deprecated',
        '@default false',
        '@example {\n  "a": 1\n}',
        '@example b'
      ]);
    });
  });
});

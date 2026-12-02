import { schemaToTypeScript } from '../../generate/schema-to-typescript';

const typeOf = (schema: Record<string, unknown>) =>
  schemaToTypeScript('T', schema).replace(/^export type T = |;$/g, '');

describe('schema-to-typescript', () => {
  describe('schemaToTypeScript', () => {
    test('writes the declaration of an object type, the optional properties marked', () => {
      expect(
        schemaToTypeScript('Post', {
          type: 'object',
          required: ['id'],
          properties: {
            id: { type: 'integer' },
            title: { type: 'string' },
            'x-key': { type: 'boolean' }
          }
        })
      ).toBe(
        "export type Post = {\n  id: number;\n  title?: string;\n  'x-key'?: boolean;\n};"
      );
    });

    test.each([
      [{ type: 'string' }, 'string'],
      [{ type: 'string', format: 'date-time' }, 'Date'],
      [{ type: 'string', format: 'date' }, 'Date'],
      [{ type: 'string', format: 'email' }, 'string'],
      [{ type: 'number' }, 'number'],
      [{ type: 'integer' }, 'number'],
      [{ type: 'boolean' }, 'boolean'],
      [{ type: 'null' }, 'null'],
      [{}, 'any'],
      [{ type: 'array', items: { type: 'string' } }, 'Array<string>'],
      [{ type: 'array' }, 'Array<any>'],
      [{ $ref: 'UserSingle' }, 'UserSingle'],
      [{ $ref: '#/$defs/UserSingle' }, 'UserSingle'],
      [{ enum: ['a', "it's"] }, "'a' | 'it\\'s'"],
      [{ enum: [1, 2] }, '1 | 2'],
      [{ enum: [] }, 'never'],
      [{ const: 'only' }, "'only'"],
      [{ const: true }, 'true'],
      [{ type: ['string', 'null'] }, 'string | null'],
      [{ type: 'object' }, '{}'],
      [
        { type: 'object', patternProperties: { '^.*$': { type: 'number' } } },
        'Record<string, number>'
      ],
      [
        { type: 'object', additionalProperties: { type: 'string' } },
        'Record<string, string>'
      ],
      [{ type: 'object', additionalProperties: true }, '{}']
    ])('writes %j as %s', (schema, type) => {
      expect(typeOf(schema)).toBe(type);
    });

    test('puts a union member of several types in parentheses', () => {
      expect(
        typeOf({
          anyOf: [{ enum: ['A', 'B'] }, { type: 'null' }, { enum: ['C'] }]
        })
      ).toBe("('A' | 'B') | null | 'C'");
      expect(
        typeOf({
          oneOf: [{ anyOf: [{ $ref: 'A' }, { $ref: 'B' }] }, { type: 'null' }]
        })
      ).toBe('(A | B) | null');
      expect(
        typeOf({ anyOf: [{ type: ['string', 'number'] }, { type: 'null' }] })
      ).toBe('(string | number) | null');
    });

    test('writes an intersection, its unions in parentheses', () => {
      expect(
        typeOf({
          allOf: [{ $ref: 'A' }, { anyOf: [{ $ref: 'B' }, { $ref: 'C' }] }]
        })
      ).toBe('A & (B | C)');
      expect(
        typeOf({
          anyOf: [{ allOf: [{ $ref: 'A' }, { $ref: 'B' }] }, { type: 'null' }]
        })
      ).toBe('(A & B) | null');
    });
  });
});

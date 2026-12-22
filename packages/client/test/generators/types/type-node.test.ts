import {
  array,
  inline,
  intersection,
  literal,
  NEVER,
  NULL,
  NUMBER,
  object,
  printDocs,
  printDeclaration,
  printType,
  propertyKey,
  record,
  reference,
  STRING,
  text,
  tuple,
  TypeNode,
  union,
  UNKNOWN
} from '../../../generators/types/type-node';

const print = (type: TypeNode, comments = true) => printType(type, comments);

const documented = object([{ name: 'id', type: STRING, docs: ['The id'] }]);

describe('type-node', () => {
  describe('union', () => {
    test('keeps the distinct types, the nested unions flattened and null last', () => {
      const type = union([union([STRING, NULL]), NUMBER, STRING]);

      expect(print(type)).toBe('string | number | null');
    });

    test('compares the types without their documentation', () => {
      const plain = object([{ name: 'id', type: STRING }]);

      expect(union([documented, plain])).toBe(documented);
    });

    test('is the type alone, unknown when any is, or never without types', () => {
      expect(union([STRING, STRING])).toBe(STRING);
      expect(union([STRING, UNKNOWN])).toBe(UNKNOWN);
      expect(union([])).toBe(NEVER);
    });
  });

  describe('intersection', () => {
    test('keeps the distinct types, without unknown', () => {
      const type = intersection([
        intersection([reference('A'), reference('B')]),
        UNKNOWN,
        reference('A')
      ]);

      expect(print(type)).toBe('A & B');
      expect(intersection([UNKNOWN])).toBe(UNKNOWN);
    });
  });

  describe('literal', () => {
    test.each([
      ['a', '"a"'],
      [-1, '-1'],
      [true, 'true'],
      [null, 'null'],
      [[1, 'b'], '[1, "b"]'],
      [{ a: 1 }, '{ a: 1; }'],
      [{}, 'Record<string, never>']
    ])('writes %j as %s', (value, expected) => {
      expect(print(inline(literal(value)))).toBe(expected);
    });
  });

  describe('propertyKey', () => {
    test.each([
      ['name', 'name'],
      ['$ref', '$ref'],
      ['200', '200'],
      ['01', '"01"'],
      ['a-b', '"a-b"'],
      ['', '""']
    ])('writes %j as %s', (name, expected) => {
      expect(propertyKey(name)).toBe(expected);
    });
  });

  describe('printDocs', () => {
    test('writes a single line, or a line each', () => {
      expect(printDocs([])).toBe('');
      expect(printDocs(['One'])).toBe('/** One */\n');
      expect(printDocs(['One', '@two'], '  ')).toBe(
        '  /**\n   * One\n   * @two\n   */\n'
      );
    });

    test('indents a line holding several, and escapes the end of a comment', () => {
      expect(printDocs(['a\r\nb */ c'])).toBe(
        '/**\n * a\n *     b *\\/ c\n */\n'
      );
    });
  });

  describe('printType', () => {
    test('writes the members of an object with their modifiers and documentation', () => {
      const type = object([
        { name: 'id', type: STRING, readonly: true, docs: ['The id'] },
        { name: 'tags', type: array(STRING), optional: true },
        { name: 'nested', type: object([{ name: 'a', type: NUMBER }]) },
        { name: 'key: string', type: UNKNOWN, index: true }
      ]);

      expect(print(type)).toBe(
        [
          '{',
          '  /** The id */',
          '  readonly id: string;',
          '  tags?: string[];',
          '  nested: {',
          '    a: number;',
          '  };',
          '  [key: string]: unknown;',
          '}'
        ].join('\n')
      );
      expect(print(type, false)).not.toContain('/**');
      expect(print(object([]))).toBe('{}');
    });

    test('groups the unions and intersections other types hold', () => {
      const either = union([STRING, NUMBER]);

      expect(print(array(either))).toBe('(string | number)[]');
      expect(print(array(inline(either)))).toBe('(string | number)[]');
      expect(print(intersection([either, reference('A')]))).toBe(
        '(string | number) & A'
      );
      expect(print(record(tuple([either, NULL])))).toBe(
        'Record<string, [string | number, null]>'
      );
    });

    test.each<[string, TypeNode]>([
      ['an object', documented],
      ['an array', array(documented)],
      ['a tuple', tuple([documented])],
      ['a reference', reference('Json', documented)],
      ['a union', union([documented, NULL])],
      ['an inline type', inline(documented)],
      ['a nested object', object([{ name: 'a', type: documented }])]
    ])(
      'writes %s on one line unless its documentation is printed',
      (_, type) => {
        expect(print(inline(type))).toContain('/** The id */\n');
        expect(print(inline(type), false)).not.toContain('\n');
        expect(print(inline(text('A')))).toBe('A');
      }
    );
  });

  describe('printDeclaration', () => {
    test('declares a type, documented when asked to', () => {
      expect(printDeclaration('Id', STRING)).toBe('export type Id = string;');
      expect(printDeclaration('A', documented)).not.toContain('/**');
      expect(printDeclaration('A', documented, true)).toContain(
        '/** The id */'
      );
    });
  });
});

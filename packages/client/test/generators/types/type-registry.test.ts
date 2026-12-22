import {
  printEnum,
  TypeRegistry
} from '../../../generators/types/type-registry';
import { OpenApiDocument, OpenApiSchemaNode } from '../../../types';

const createRegistry = (
  schemas?: Record<string, OpenApiSchemaNode>,
  hoisted: string[] = []
) =>
  new TypeRegistry(
    { components: schemas && { schemas } } as OpenApiDocument,
    hoisted
  );

const names = (registry: TypeRegistry) =>
  [...registry.namedTypes].map(([key, { name }]) => [key, name]);

describe('type-registry', () => {
  describe('TypeRegistry', () => {
    test('names the schemas of an Appweaver API after their title, and the hoisted ones', () => {
      const registry = createRegistry(
        {
          'def-1': { title: 'Post' },
          'def-2': { title: 'Not a name' },
          'def-3': {},
          Pet: { title: 'Pet' },
          SortDirection: { enum: ['asc'] }
        },
        ['SortDirection']
      );

      expect(names(registry)).toEqual([
        ['def-1', 'Post'],
        ['SortDirection', 'SortDirection']
      ]);
      expect(registry.hasType('Post')).toBe(true);
      expect(registry.hasType('Pet')).toBe(false);
      expect(names(createRegistry())).toEqual([]);
    });

    test('shares the name of equal schemas, and tells the other ones apart', () => {
      const registry = createRegistry({
        'def-1': { title: 'Post', type: 'object' },
        'def-2': { title: 'Post', type: 'object' },
        'def-3': { title: 'Post', type: 'string' }
      });

      expect(names(registry)).toEqual([
        ['def-1', 'Post'],
        ['def-2', 'Post'],
        ['def-3', 'Post_']
      ]);
    });

    test('keeps the names the generated types use themselves', () => {
      expect(names(createRegistry({ 'def-1': { title: 'File' } }))).toEqual([
        ['def-1', 'File_']
      ]);
    });
  });

  describe('claim', () => {
    test('gives a name once', () => {
      const registry = createRegistry();

      expect(registry.claim('JsonResponse')).toBe('JsonResponse');
      expect(registry.claim('JsonResponse')).toBe('JsonResponse_');
      expect(registry.claim('JsonResponse')).toBe('JsonResponse__');
    });
  });

  describe('declareEnum', () => {
    test.each([
      ['PostSingle/status', 'PostSingleStatus'],
      ['GeoCondition/_within/anyOf/0/type', 'GeoConditionWithinAnyOf0Type'],
      [
        'paths//api/{id}/get/parameters/query/sort-by',
        'PathsApiIdGetParametersQuerySortBy'
      ],
      ['pet', 'Pet'],
      ['3d/kind', 'Value3dKind']
    ])('names the enum of %s %s', (path, name) => {
      expect(createRegistry().declareEnum(path, { enum: ['a'] })).toBe(name);
    });

    test('declares an enum of the same name and values once', () => {
      const registry = createRegistry();
      const declare = (...values: string[]) =>
        registry.declareEnum('Post/status', { enum: values });

      expect(declare('a')).toBe('PostStatus');
      expect(declare('a')).toBe('PostStatus');
      expect(declare('b')).toBe('PostStatusEnum');
      expect(declare('b')).toBe('PostStatusEnum');
      expect(declare('c')).toBe('PostStatusEnum_');
      expect([...registry.enums.keys()]).toEqual([
        'PostStatus',
        'PostStatusEnum',
        'PostStatusEnum_'
      ]);
    });

    test('gives another name to an enum named as a schema', () => {
      const registry = createRegistry({ 'def-1': { title: 'PostStatus' } });

      expect(registry.declareEnum('Post/status', { enum: ['a'] })).toBe(
        'PostStatusEnum'
      );
    });

    test('names the enum of a named schema as the schema', () => {
      const schema = { title: 'PostStatus', enum: ['a'] };
      const registry = createRegistry({ 'def-1': schema });

      expect(registry.declareEnum('PostStatus', schema)).toBe('PostStatus');
      expect(registry.enums.get('PostStatus')).toEqual([['a', 'a']]);
    });

    test('names the error codes of the problem details, unless a schema has the name', () => {
      const declare = (registry: TypeRegistry) =>
        registry.declareEnum('ProblemDetails/code', { enum: ['A'] });

      expect(declare(createRegistry())).toBe('ErrorCode');
      expect(declare(createRegistry({ 'def-1': { title: 'ErrorCode' } }))).toBe(
        'ProblemDetailsCode'
      );
    });

    test('names the members after their values', () => {
      const registry = createRegistry();
      const values = [
        'a',
        'b-c',
        'b_c',
        '3d',
        '-x',
        'a+b',
        '+',
        '',
        1,
        1.5,
        -2
      ];

      registry.declareEnum('E', { enum: [...values, 'a', null] });

      expect(registry.enums.get('E')).toEqual([
        ['a', 'a'],
        ['b_c', 'b-c'],
        ['b_c_', 'b_c'],
        ['Value3d', '3d'],
        ['ValueMinusx', '-x'],
        ['aPlusb', 'a+b'],
        ['+', '+'],
        ['', ''],
        ['Value1', 1],
        ['Value1_5', 1.5],
        ['ValueMinus2', -2]
      ]);
    });

    test('names the members as the schema does', () => {
      const registry = createRegistry();

      registry.declareEnum('A', { enum: [1, 2], 'x-enum-varnames': ['One'] });
      registry.declareEnum('B', { enum: [1], 'x-enumNames': ['One'] });

      expect(registry.enums.get('A')).toEqual([
        ['One', 1],
        ['Value2', 2]
      ]);
      expect(registry.enums.get('B')).toEqual([['One', 1]]);
    });
  });

  describe('printEnum', () => {
    test('declares a constant object and the type of its values', () => {
      expect(
        printEnum('Sort', [
          ['asc', 'asc'],
          ['b-c', 1]
        ])
      ).toBe(
        [
          'export const Sort = {',
          '  asc: "asc",',
          '  "b-c": 1,',
          '} as const;',
          'export type Sort = (typeof Sort)[keyof typeof Sort];'
        ].join('\n')
      );
    });

    test('declares the object without a value for a declaration file', () => {
      expect(printEnum('Sort', [['asc', 'asc']], true)).toBe(
        [
          'export declare const Sort: {',
          '  readonly asc: "asc";',
          '};',
          'export type Sort = (typeof Sort)[keyof typeof Sort];'
        ].join('\n')
      );
    });
  });
});

import { exportConfig } from '../../export/export-config';
import { configOverrides } from '@appweaver/common';
import { escapeFormula, toCsv } from '../../utils/export-util';

const DELIMITER = exportConfig.CSV_DELIMITER;

describe('export-util', () => {
  describe('toCsv', () => {
    test('converts records into delimited rows', () => {
      const csv = toCsv([
        { id: 1, title: 'First' },
        { id: 2, title: 'Second' }
      ]);

      expect(csv).toBe(`1${DELIMITER}First\n2${DELIMITER}Second\n`);
    });

    test('adds a header row when requested', () => {
      const csv = toCsv([{ id: 1, title: 'First' }], true);

      expect(csv.split('\n')[0]).toBe(`id${DELIMITER}title`);
    });

    test('returns an empty string for no records', () => {
      expect(toCsv([])).toBe('');
    });

    test('formats dates as ISO strings', () => {
      const date = new Date('2026-03-01T10:20:30.000Z');

      const csv = toCsv([{ createdAt: date }]);

      expect(csv.trim()).toBe(date.toISOString());
    });

    test('writes false as 0, apart from the empty cell of a null', () => {
      const csv = toCsv([{ a: true, b: false, c: null }]);

      expect(csv.trim()).toBe(`1${DELIMITER}0${DELIMITER}`);
    });

    test('writes the records in the given columns, so the rows of several calls line up', () => {
      const csv = toCsv([{ title: 'First', extra: 'x' }, { id: 2 }], true, [
        'id',
        'title'
      ]);

      expect(csv).toBe(
        `id${DELIMITER}title\n${DELIMITER}First\n2${DELIMITER}\n`
      );
    });

    test('serializes nested objects as JSON', () => {
      const csv = toCsv([{ metadata: { views: 3 } }]);

      expect(csv.trim()).toBe('"{""views"":3}"');
    });

    test('joins the arrays of plain values with the join delimiter', () => {
      const csv = toCsv([{ tags: ['a', 'b'], scores: [1, 2] }]);

      expect(csv.trim()).toBe(`a,b${DELIMITER}1,2`);
    });

    test('serializes the arrays of objects as JSON', () => {
      const csv = toCsv([{ items: [{ id: 1 }] }]);

      expect(csv.trim()).toBe('"[{""id"":1}]"');
    });

    test('escapes the text cells starting like a formula', () => {
      const csv = toCsv([{ a: '=HYPERLINK("x")', b: '@SUM(A1)', c: ['+cmd'] }]);

      expect(csv.trim()).toBe(
        `"'=HYPERLINK(""x"")"${DELIMITER}'@SUM(A1)${DELIMITER}'+cmd`
      );
    });

    test('quotes values containing the delimiter', () => {
      const csv = toCsv([{ title: `First${DELIMITER}Second` }]);

      expect(csv.trim()).toBe(`"First${DELIMITER}Second"`);
    });

    test('keeps null and undefined values empty', () => {
      const csv = toCsv([{ a: null, b: undefined, c: 'value' }]);

      expect(csv.trim()).toBe(`${DELIMITER}${DELIMITER}value`);
    });

    test('writes boolean and numeric values as is', () => {
      const csv = toCsv([{ enabled: true, views: 42 }]);

      expect(csv.trim()).toBe(`1${DELIMITER}42`);
    });

    test('writes the numbers as JavaScript writes them', () => {
      const csv = toCsv([{ a: 10n, b: -0, c: NaN, d: 1e21 }]);

      expect(csv).toBe(`10${DELIMITER}0${DELIMITER}NaN${DELIMITER}1e+21\n`);
    });

    test('quotes the cells holding a quote or a line feed, doubling the quotes', () => {
      const csv = toCsv([
        { a: 'say "hi"', b: 'line\nbreak', c: 'cr\rhere', d: ' padded ' }
      ]);

      expect(csv).toBe(
        ['"say ""hi"""', '"line\nbreak"', 'cr\rhere', ' padded \n'].join(
          DELIMITER
        )
      );
    });

    test('writes the header cells as any other cell', () => {
      const csv = toCsv([{ [`a${DELIMITER}b`]: 1, 'q"': 2, '=x': 3 }], true);

      expect(csv).toBe(
        `"a${DELIMITER}b"${DELIMITER}"q"""${DELIMITER}'=x\n1${DELIMITER}2${DELIMITER}3\n`
      );
    });

    test('writes the columns of the first record, leaving out the keys of the others', () => {
      const csv = toCsv([{ a: 1 }, { a: 2, b: 3 }], true);

      expect(csv).toBe('a\n1\n2\n');
    });

    test('writes the header of the given columns without a record', () => {
      expect(toCsv([], true, ['id', 'title'])).toBe(`id${DELIMITER}title\n`);
      expect(toCsv([], false, ['id', 'title'])).toBe('');
    });

    test('writes an empty cell for an empty value', () => {
      const csv = toCsv([
        { a: { toJSON: () => undefined }, b: [], c: {}, d: '' }
      ]);

      expect(csv).toBe(`${DELIMITER}${DELIMITER}{}${DELIMITER}\n`);
    });

    test('writes a null record as a row of empty cells', () => {
      const csv = toCsv([{ a: 1, b: 2 }, null]);

      expect(csv).toBe(`1${DELIMITER}2\n${DELIMITER}\n`);
    });

    test('reads a column the record has no key of as the path to a nested value', () => {
      const csv = toCsv(
        [
          {
            author: { name: 'Ana', tags: null },
            tags: ['x', 'y'],
            'a.b': 'flat',
            a: { b: 'nested' },
            '': { x: 'dot' }
          }
        ],
        false,
        [
          'author.name',
          'tags[0]',
          'a.b',
          'author["name"]',
          "author[ 'name' ]",
          'author.missing.deep',
          'author.tags.first',
          '.x',
          'a[b'
        ]
      );

      expect(csv).toBe(
        ['Ana', 'x', 'flat', 'Ana', '', '', '', 'dot', '\n'].join(DELIMITER)
      );
    });

    test('writes the arrays of cells as they are', () => {
      const csv = toCsv([
        [1, 'a'],
        [2, `b${DELIMITER}c`]
      ]);

      expect(csv).toBe(`1${DELIMITER}a\n2${DELIMITER}"b${DELIMITER}c"\n`);
    });

    test('cuts the arrays of cells to the given columns', () => {
      const rows = [[1, 'a', 'x'], [2]];

      const csv = toCsv(rows, true, ['id', 'title']);

      expect(csv).toBe(`id${DELIMITER}title\n1${DELIMITER}a\n2\n`);
      expect(rows[0]).toEqual([1, 'a', 'x']);
    });

    test('throws for a header of arrays of cells without columns', () => {
      expect(() => toCsv([[1, 'a']], true)).toThrow(
        'Undiscoverable Columns: header option requires column option or object records'
      );
    });

    test('throws for a record that is no object', () => {
      expect(() => toCsv([{ a: 1 }, 'text'])).toThrow(
        'Invalid Record: expect an array or an object, got "text"'
      );
    });

    test('throws for a value that is no data', () => {
      expect(() => toCsv([{ a: () => 1 }])).toThrow(
        'Invalid Casting Value: returned value must return a string, an object, null or undefined, got undefined'
      );
      expect(() => toCsv([{ a: new Date('invalid') }])).toThrow(RangeError);
    });

    describe('with another delimiter', () => {
      afterEach(() => {
        delete configOverrides.EXPORT_CSV_DELIMITER;
        delete configOverrides.EXPORT_CSV_JOIN_DELIMITER;
      });

      test('quotes the cells holding it', () => {
        configOverrides.EXPORT_CSV_DELIMITER = '||';
        configOverrides.EXPORT_CSV_JOIN_DELIMITER = ' | ';

        const csv = toCsv([{ a: 'x||y', b: 'x|y;z', c: ['p', 'q'] }], true);

        expect(csv).toBe('a||b||c\n"x||y"||x|y;z||p | q\n');
      });

      test('quotes no cell for an empty one', () => {
        configOverrides.EXPORT_CSV_DELIMITER = '';

        expect(toCsv([{ a: 'x', b: 'y' }], true)).toBe('ab\nxy\n');
      });
    });
  });

  describe('escapeFormula', () => {
    afterEach(() => {
      delete configOverrides.EXPORT_CSV_ESCAPE_FORMULAS;
    });

    test('prefixes the text a spreadsheet would run as a formula', () => {
      for (const value of [
        '=1+1',
        '+cmd|x',
        '-2+3+cmd',
        '@SUM(A1)',
        '\tx',
        '\rx'
      ]) {
        expect(escapeFormula(value)).toBe(`'${value}`);
      }
    });

    test('keeps signed numeric text and plain text', () => {
      for (const value of [
        '+385 91 123 4567',
        '-12.5',
        '+1 (555) 010-9999',
        'Title',
        ''
      ]) {
        expect(escapeFormula(value)).toBe(value);
      }
    });

    test('keeps every value with the escaping off', () => {
      configOverrides.EXPORT_CSV_ESCAPE_FORMULAS = false;

      expect(escapeFormula('=1+1')).toBe('=1+1');
    });
  });
});

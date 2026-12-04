import { Value } from 'typebox/value';
import {
  Duration,
  parseDurationMs,
  parseDurationSeconds,
  parseSize,
  parseUnit,
  schemaNode,
  Size
} from '../../utils';

describe('unit-util', () => {
  describe('parseDurationMs', () => {
    test.each([
      [1500, 1500],
      [0, 0],
      [12.4, 12],
      ['5000', 5000],
      ['200ms', 200],
      ['30s', 30_000],
      [' 1.5 m ', 90_000],
      ['12h', 43_200_000],
      ['7d', 604_800_000],
      ['2w', 1_209_600_000]
    ])('parses %j as %i ms', (value, ms) => {
      expect(parseDurationMs(value)).toBe(ms);
    });

    test.each([
      [-1],
      [Number.NaN],
      [Infinity],
      ['soon'],
      ['5y'],
      ['-1s'],
      [''],
      [null],
      [{}]
    ])('rejects %j', (value) => {
      expect(parseDurationMs(value)).toBeUndefined();
    });
  });

  describe('parseDurationSeconds', () => {
    test('parses a duration into seconds, a bare number being milliseconds', () => {
      expect(parseDurationSeconds('1h')).toBe(3600);
      expect(parseDurationSeconds('86400')).toBe(86.4);
      expect(parseDurationSeconds(60_000)).toBe(60);
      expect(parseDurationSeconds('soon')).toBeUndefined();
    });
  });

  describe('parseSize', () => {
    test.each([
      [2048, 2048],
      ['512', 512],
      ['10B', 10],
      ['64K', 65_536],
      ['64KB', 65_536],
      ['64kib', 65_536],
      ['5MB', 5 * 1024 ** 2],
      ['1.5G', 1.5 * 1024 ** 3],
      ['2TiB', 2 * 1024 ** 4]
    ])('parses %j as %i bytes', (value, bytes) => {
      expect(parseSize(value)).toBe(bytes);
    });

    test.each([[-5], ['big'], ['5PB'], ['5 M B'], [''], [undefined]])(
      'rejects %j',
      (value) => {
        expect(parseSize(value)).toBeUndefined();
      }
    );
  });

  describe('parseUnit', () => {
    test('parses by the unit of the key', () => {
      expect(parseUnit('duration', '1s')).toBe(1000);
      expect(parseUnit('size', '1K')).toBe(1024);
    });
  });

  describe('Duration', () => {
    test('takes milliseconds or a duration string, marked for the config parser', () => {
      const schema = Duration({ default: '1h', minimum: 1000 });

      expect(schemaNode(schema)).toMatchObject({
        unit: 'duration',
        unitMinimum: 1000,
        default: '1h'
      });
      expect(Value.Check(schema, 5000)).toBe(true);
      expect(Value.Check(schema, '15m')).toBe(true);
      expect(Value.Check(schema, 500)).toBe(false);
      expect(Value.Check(schema, 'later')).toBe(false);
      expect(schemaNode(Duration()).unitMinimum).toBeUndefined();
    });
  });

  describe('Size', () => {
    test('takes bytes or a size string, marked for the config parser', () => {
      const schema = Size({ default: '5MB' });

      expect(schemaNode(schema).unit).toBe('size');
      expect(Value.Check(schema, 1024)).toBe(true);
      expect(Value.Check(schema, '64KB')).toBe(true);
      expect(Value.Check(schema, '64 bytes')).toBe(false);
    });
  });
});

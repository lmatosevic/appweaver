import { Value } from 'typebox/value';
import { configSections } from '@appweaver/common';
import '../../resource/resource-config';

describe('resource-config', () => {
  describe('resourceConfig', () => {
    test('bounds the periods of an aggregate', () => {
      const schema = [...configSections.values()].find(
        (section) => section.prefix === 'RESOURCE_'
      )!.schema.properties.AGGREGATE_MAX_PERIODS;

      expect(Value.Check(schema, 10000)).toBe(true);
      expect(Value.Check(schema, 10001)).toBe(false);
    });
  });
});

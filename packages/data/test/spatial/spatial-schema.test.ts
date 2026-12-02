import { Value } from 'typebox/value';
import {
  spatialFieldSchema,
  geometrySchema
} from '../../spatial/spatial-schema';
import { schemaNode } from '@appweaver/common';

const point = { type: 'Point', coordinates: [15.9, 45.8] };
const line = {
  type: 'LineString',
  coordinates: [
    [0, 0],
    [1, 1]
  ]
};

describe('geo-schema', () => {
  describe('geometrySchema', () => {
    test('checks the coordinates of a geometry type', () => {
      expect(Value.Check(geometrySchema('Point'), point)).toBe(true);
      expect(Value.Check(geometrySchema('Point'), line)).toBe(false);
      expect(Value.Check(geometrySchema('LineString'), line)).toBe(true);
      expect(
        Value.Check(geometrySchema('Point'), {
          type: 'Point',
          coordinates: [15.9, 91]
        })
      ).toBe(false);
      // A ring of fewer than four positions
      expect(
        Value.Check(geometrySchema('Polygon'), {
          type: 'Polygon',
          coordinates: [line.coordinates]
        })
      ).toBe(false);
    });
  });

  describe('spatialFieldSchema', () => {
    test('takes the geometries of the field type', () => {
      const schema = spatialFieldSchema({
        type: 'point',
        description: 'Where'
      });
      expect(Value.Check(schema, point)).toBe(true);
      expect(Value.Check(schema, { lat: 45.8, lng: 15.9 })).toBe(false);
      expect(Value.Check(schema, null)).toBe(false);
      expect(schemaNode(schema).description).toBe('Where');

      const any = spatialFieldSchema({ type: 'geometry' });
      expect(Value.Check(any, point)).toBe(true);
      expect(Value.Check(any, line)).toBe(true);
    });

    test('takes a { lat, lng } as the input of a field holding points', () => {
      const latLng = { lat: 45.8, lng: 15.9 };
      expect(
        Value.Check(spatialFieldSchema({ type: 'point' }, true), latLng)
      ).toBe(true);
      expect(
        Value.Check(spatialFieldSchema({ type: 'geometry' }, true), latLng)
      ).toBe(true);
      expect(
        Value.Check(spatialFieldSchema({ type: 'polygon' }, true), latLng)
      ).toBe(false);
    });

    test('keeps a nullable field nullable and a hidden one hidden', () => {
      for (const type of ['point', 'geometry'] as const) {
        const schema = spatialFieldSchema(
          { type, required: false, hidden: true },
          true
        );
        expect(Value.Check(schema, null)).toBe(true);
        expect(Value.Check(schema, point)).toBe(true);
        expect(schemaNode(schema).hidden).toBe(true);
      }
    });
  });
});

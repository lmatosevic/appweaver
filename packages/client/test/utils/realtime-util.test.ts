import { realtimeSpec } from '../../utils/realtime-util';
import { createOpenApiSchema } from '../fixtures/openapi-schema';
import { createRealtimeOpenApiSchema } from '../fixtures/realtime-spec';

describe('realtime-util', () => {
  describe('realtimeSpec', () => {
    test('reads the realtime extension', () => {
      expect(realtimeSpec(createRealtimeOpenApiSchema())?.routePrefix).toBe(
        '/api/realtime'
      );
    });

    test('returns nothing for an API without realtime routes', () => {
      expect(realtimeSpec(createOpenApiSchema())).toBeUndefined();
    });
  });
});

import { aiEndpointSchema } from '../config';

describe('config', () => {
  describe('aiEndpointSchema', () => {
    test('marks the credentials of an endpoint secret, its headers too', () => {
      expect(aiEndpointSchema.properties.apiKey).toMatchObject({
        secret: true
      });
      expect(aiEndpointSchema.properties.headers).toMatchObject({
        secret: true
      });
    });
  });
});

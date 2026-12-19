import { HealthClient } from '../../../clients/modules/health-client';
import { ResourceClient } from '../../../clients/modules/resource-client';
import { createStubClient } from '../../fixtures/stub-client';

describe('base-module', () => {
  describe('withSignal', () => {
    test('sends the requests of the view with the signal', async () => {
      const stub = createStubClient({ data: { id: 1 } });
      const posts = new ResourceClient<any>(stub.client, '/api/posts');
      const { signal } = new AbortController();

      await expect(posts.withSignal(signal).find(1)).resolves.toEqual({
        id: 1
      });
      expect(stub.lastCall().params.signal).toBe(signal);
      expect(stub.lastCall().path).toBe('/api/posts/{id}');

      await posts.find(1);
      expect(stub.lastCall().params.signal).toBeUndefined();
    });

    test('keeps the signal of the request options', async () => {
      const stub = createStubClient();
      const posts = new ResourceClient<any>(stub.client, '/api/posts');
      const own = new AbortController().signal;

      await posts
        .withSignal(new AbortController().signal)
        .find(1, { signal: own });

      expect(stub.lastCall().params.signal).toBe(own);
    });

    test('sends the raw requests of the view with the signal', async () => {
      const stub = createStubClient({ data: { status: 'up' } });
      const health = new HealthClient<any>(stub.client, '/health');
      const { signal } = new AbortController();

      await health.withSignal(signal).check();
      expect(stub.lastCall().params.signal).toBe(signal);

      const raw = await health.withSignal(signal).raw.ready();
      expect(raw.data).toEqual({ status: 'up' });
      expect(stub.lastCall().params.signal).toBe(signal);
    });
  });
});

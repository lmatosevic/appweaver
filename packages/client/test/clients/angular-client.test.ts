import { firstValueFrom } from 'rxjs';
import { AngularClient } from '../../clients/angular-client';

class TestClient extends AngularClient {
  public post = this.resourceClient<any>('/api/posts');
  public tag = this.resourceClient<any>('/api/tags', {
    query: 'get',
    aggregate: 'get'
  });
  public payments = this.paymentsClient<any>('/api');
}

describe('angular-client', () => {
  /** Creates a client whose fetch handler records every outgoing request. */
  const createClient = () => {
    const requests: Request[] = [];
    const client = new TestClient(
      async (input) => {
        requests.push(input as Request);
        return new Response(JSON.stringify({ ok: true }), {
          headers: { 'Content-Type': 'application/json' }
        });
      },
      { baseUrl: 'https://api.test' }
    );
    return { client, lastRequest: () => requests[requests.length - 1] };
  };

  describe('resourceClient', () => {
    test('returns observables from the resource operations', async () => {
      const { client, lastRequest } = createClient();

      const result = await firstValueFrom(client.post.query({}));

      expect(result).toEqual({ ok: true });
      expect(lastRequest().method).toBe('POST');
    });

    test('applies the configured query and aggregate methods', async () => {
      const { client, lastRequest } = createClient();

      await firstValueFrom(client.tag.query({ size: 5 }));
      expect(lastRequest().method).toBe('GET');
      expect(new URL(lastRequest().url).pathname).toBe('/api/tags/query');

      await firstValueFrom(client.tag.aggregate({ interval: '1d' }));
      expect(lastRequest().method).toBe('GET');
      expect(new URL(lastRequest().url).pathname).toBe('/api/tags/aggregate');
    });

    test('returns observables of the raw responses from the raw operations', async () => {
      const { client, lastRequest } = createClient();

      const result = await firstValueFrom(client.post.raw.find(3));

      expect(result.data).toEqual({ ok: true });
      expect(result.error).toBeUndefined();
      expect(result.response.status).toBe(200);
      expect(new URL(lastRequest().url).pathname).toBe('/api/posts/3');
      await expect(firstValueFrom(client.post.find(3))).resolves.toEqual({
        ok: true
      });
    });

    test('emits the error of a raw operation instead of failing', async () => {
      const client = new TestClient(
        async () =>
          new Response(
            JSON.stringify({ code: 'RESOURCE_NOT_FOUND', status: 404 }),
            { status: 404, headers: { 'Content-Type': 'application/json' } }
          ),
        { baseUrl: 'https://api.test' }
      );

      const result = await firstValueFrom(client.post.raw.find(3));

      expect(result.data).toBeUndefined();
      expect(result.error?.code).toBe('RESOURCE_NOT_FOUND');
      expect(result.response.status).toBe(404);
      await expect(firstValueFrom(client.post.find(3))).rejects.toMatchObject({
        code: 'RESOURCE_NOT_FOUND'
      });
    });
  });

  describe('paymentsClient', () => {
    test('returns observables from the payments operations', async () => {
      const { client, lastRequest } = createClient();

      const result = await firstValueFrom(
        client.payments.cancelSubscription('s1', { atPeriodEnd: false })
      );

      expect(result).toEqual({ ok: true });
      expect(lastRequest().method).toBe('POST');
      expect(new URL(lastRequest().url).pathname).toBe(
        '/api/payment-subscriptions/s1/cancel'
      );
      await expect(lastRequest().json()).resolves.toEqual({
        atPeriodEnd: false
      });
    });

    test('returns observables of the raw responses from the raw operations', async () => {
      const { client, lastRequest } = createClient();

      const result = await firstValueFrom(
        client.payments.raw.resumeSubscription('s1')
      );

      expect(result.data).toEqual({ ok: true });
      expect(result.response.status).toBe(200);
      expect(new URL(lastRequest().url).pathname).toBe(
        '/api/payment-subscriptions/s1/resume'
      );
    });
  });
});

import { FastifyReply, FastifyRequest, RouteOptions } from 'fastify';
import { ROUTE } from '@appweaver/common';
import { define, inject } from '@appweaver/core';
import { Server } from '@appweaver/web';
import { channelRegistry } from '../channel/channel-registry';
import { messagingConfig, messagingWebhooksConfig } from '../config';
import type { MessagingInbox } from '../inbox/messaging-inbox';

const INBOX = 'MessagingInbox';

/**
 * Registers the web part of the messaging: the webhook of every configured channel whose driver receives by one
 * (`/messaging/webhooks/<channel>`), at the root of the server, which the provider of a channel posts its messages
 * to. Only the channels of the config have one, never the built-in `memory` channel, a channel of a driver without
 * the `webhook` capability or one with `receive: 'none'`.
 */
export function registerMessagingRoutes(): void {
  define(Object.assign(webhookRoutes, { apiPrefix: false }), ROUTE, 'append');
}

/**
 * The routes the providers call, in a scope of their own: the body of a webhook is kept as it was received, since
 * its signature is computed over its bytes.
 */
async function webhookRoutes(server: Server): Promise<void> {
  server.removeAllContentTypeParsers();
  server.addContentTypeParser(
    '*',
    { parseAs: 'buffer', bodyLimit: messagingWebhooksConfig.BODY_MAX_SIZE },
    (_request, body, done) => done(null, body)
  );

  server.route({
    // A provider checks the endpoint with a GET before it posts to it
    method: ['GET', 'POST'],
    url: '/messaging/webhooks/:channel',
    handler: async (request: FastifyRequest, reply: FastifyReply) => {
      const { channel } = request.params as { channel: string };
      const inbox = inject<MessagingInbox, false>(INBOX, false);
      // A channel that takes no webhook answers like one that does not exist, so a stranger learns neither its name
      // nor its driver
      if (
        !inbox?.enabled() ||
        !Object.hasOwn(messagingConfig.CHANNELS, channel) ||
        !(await inbox.hasWebhook(channel))
      ) {
        return reply.callNotFound();
      }
      // Answered once the messages are stored: their handling never delays the provider, which posts them again
      // otherwise
      const response = await inbox.receiveWebhook(channel, {
        method: request.method,
        url: publicUrl(channel, request.url),
        headers: request.headers,
        query: request.query as Record<string, string | undefined>,
        body: Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0)
      });
      return reply
        .code(response?.status ?? 200)
        .headers(response?.headers ?? {})
        .send(response?.body ?? '');
    },
    // Called by the providers, not a part of the API of the application
    schema: { hide: true },
    config: { audit: false, compress: false }
  } as RouteOptions);
}

/** The URL a provider posted to, as it signed it: the public URL of the webhook with the query of the request. */
function publicUrl(channel: string, requestUrl: string): string {
  const query = requestUrl.includes('?')
    ? requestUrl.slice(requestUrl.indexOf('?'))
    : '';
  return `${channelRegistry().channel(channel).webhookUrl}${query}`;
}

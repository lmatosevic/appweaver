import { Type } from 'typebox';
import { inject } from '@appweaver/core';
import {
  MEMORY_CHANNEL,
  memoryMailbox,
  messagingConfig,
  MessagingService
} from '@appweaver/messaging';
import { registerRoute } from '@appweaver/web';
import { MAIL_CHANNEL } from './mail-listener';

const count = Type.Integer({ minimum: 0 });

// An admin reads the mailbox on demand
registerRoute(
  (router) => {
    router.get(
      '/inbox/mail',
      {
        schema: {
          tags: ['Inbox'],
          summary: 'List the emails of the mailbox',
          description:
            'Read from the mailbox on demand, the newest first, whether or not they were submitted to the inbox.',
          querystring: Type.Object({
            from: Type.Optional(Type.String({ maxLength: 255 })),
            subject: Type.Optional(Type.String({ maxLength: 255 })),
            unseen: Type.Optional(Type.Boolean()),
            limit: Type.Integer({ minimum: 1, maximum: 50, default: 20 })
          }),
          response: {
            200: Type.Object({
              items: Type.Array(
                Type.Object({
                  id: Type.String(),
                  from: Type.String(),
                  subject: Type.String(),
                  receivedAt: Type.String({ format: 'date-time' })
                })
              )
            })
          }
        }
      },
      async (req) => {
        const { items } = await inject(MessagingService).fetch(
          MAIL_CHANNEL,
          req.query
        );
        return {
          items: items.map((email) => ({
            id: email.providerMessageId,
            from: email.from.address,
            subject: email.subject ?? '',
            receivedAt: email.receivedAt.toISOString()
          }))
        };
      }
    );

    router.post(
      '/inbox/mail/sync',
      {
        schema: {
          tags: ['Inbox'],
          summary: 'Read the new emails of the mailbox now',
          description:
            'Stores the emails that arrived since the last read, without waiting for the connection of the mailbox ' +
            'or the next poll. Their lines are submitted by the listener, as a job of the queue.',
          response: {
            200: Type.Object({ stored: count })
          }
        }
      },
      async () => ({
        stored: await inject(MessagingService).sync(MAIL_CHANNEL)
      })
    );

    // The mailbox of dev and of the tests is kept in the process, so this route plays the sender of an email. With
    // an IMAP mailbox (MESSAGING_CHANNELS_MAIL_DRIVER=imap) it is not registered
    if (messagingConfig.CHANNELS[MAIL_CHANNEL]?.driver === MEMORY_CHANNEL) {
      router.post(
        '/inbox/mail/simulate',
        {
          schema: {
            tags: ['Inbox'],
            summary: 'Deliver an email to the memory mailbox',
            description:
              'With the `memory` driver only: an email arrives in the mailbox, as if it was sent to it.',
            body: Type.Object({
              from: Type.String({
                format: 'email',
                example: 'jane@example.com'
              }),
              subject: Type.String({
                maxLength: 255,
                example: 'Urgent: the invoice is broken'
              }),
              text: Type.String({
                maxLength: 20000,
                example: 'The payment failed twice.\nCan we have a call?'
              })
            }),
            response: {
              202: Type.Object({ id: Type.String() })
            }
          }
        },
        async (req, reply) => {
          const email = memoryMailbox(MAIL_CHANNEL).deliver(req.body);
          return reply.status(202).send({ id: email.providerMessageId });
        }
      );
    }
  },
  { roles: ['Admin'] }
);

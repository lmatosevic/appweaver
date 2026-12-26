import { Type } from 'typebox';
import { injectService } from '@appweaver/core';
import { registerRoute } from '@appweaver/web';
import db from '@db/client';

registerRoute(
  (router) => {
    router.post(
      '/support/tickets',
      {
        schema: {
          tags: ['Support form'],
          summary: 'Open a ticket from the public support form',
          description:
            'Needs no account. The customer is matched by email, and only the reference is returned. A customer leaving a phone number is also told of the ticket and of its replies by a text message, on the number of their last request: it is not verified.',
          body: Type.Object({
            name: Type.String({ minLength: 1, maxLength: 150 }),
            email: Type.String({ format: 'email', maxLength: 255 }),
            phone: Type.Optional(
              Type.String({
                pattern: '^\\+[1-9][0-9]{6,14}$',
                description: 'In the E.164 format.',
                example: '+15005550006'
              })
            ),
            subject: Type.String({ minLength: 3, maxLength: 200 }),
            description: Type.String({ minLength: 10, maxLength: 20000 })
          }),
          response: {
            201: Type.Object({
              reference: Type.String({ example: 'HD-7K2Q9X' }),
              status: Type.String({ example: 'New' })
            })
          }
        }
      },
      async (req, reply) => {
        const { name, email, phone, subject, description } = req.body;

        // The ticket only matches or creates its customer, so the number of a returning one is stored here
        if (phone) {
          await db.customer.updateMany({ where: { email }, data: { phone } });
        }

        // A customer never picks the priority or the team, triage does
        const ticket = await injectService('Ticket').create({
          subject,
          description,
          channel: 'Web',
          priority: 'Normal',
          customer: { email, name, phone }
        });

        return reply
          .status(201)
          .send({ reference: ticket.reference, status: ticket.status });
      }
    );
  },
  {
    public: true,
    // Checked only when reCAPTCHA is enabled in the configuration
    recaptcha: true,
    recaptchaAction: 'support_form',
    rateLimit: { max: 5, timeWindow: '10 minutes' }
  }
);

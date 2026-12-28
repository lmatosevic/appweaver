import { Type } from 'typebox';
import { injectService, withoutPolicies } from '@appweaver/core';
import { registerRoute } from '@appweaver/web';

registerRoute(
  (router) => {
    router.post(
      '/support/tickets',
      {
        schema: {
          tags: ['Support form'],
          summary: 'Open a ticket from the public support form',
          description:
            'Needs no account. The customer is matched by email, and only the reference is returned. A new customer leaving a phone number is also told of the ticket and of its replies by a text message. The number of a returning one is never changed here: anyone knows an email, so only an agent changes it.',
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

        // A customer never picks the priority or the team, triage does. The
        // customer is created or only matched, so a stranger naming the email of
        // another one changes neither their name nor their phone. The policies
        // deny an anonymous request, the form opens the ticket itself
        const ticket = await withoutPolicies(() =>
          injectService('Ticket').create({
            subject,
            description,
            channel: 'Web',
            priority: 'Normal',
            customer: { email, name, phone }
          })
        );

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

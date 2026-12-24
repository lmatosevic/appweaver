import { defineModule, MessageChannel, SmsSender } from '@appweaver/common';
import { twilioConfig } from './config';

/**
 * The Twilio SMS sender, and the `twilio` driver of the channels of `@appweaver/messaging`, receiving the text and
 * WhatsApp messages of a Twilio number.
 */
export default defineModule({
  name: '@appweaver/twilio',
  config: [twilioConfig],
  loggers: ['sms', 'messaging'],
  providers: [
    {
      contract: SmsSender,
      name: 'twilio',
      load: () => import('./twilio-sms')
    },
    {
      contract: MessageChannel,
      name: 'twilio',
      load: () => import('./twilio-channel')
    }
  ]
});

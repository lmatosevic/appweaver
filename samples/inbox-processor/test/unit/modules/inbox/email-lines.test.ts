import { emailLines } from '@/modules/inbox/email-lines';
import { inboxConfig } from '@/modules/inbox/config';

describe('emailLines', () => {
  test('returns the subject, then the lines of the text', () => {
    expect(
      emailLines({
        subject: 'Urgent: invoice',
        text: 'The payment failed.\r\n\r\n  Can we have a call?  \n'
      })
    ).toEqual([
      'Urgent: invoice',
      'The payment failed.',
      'Can we have a call?'
    ]);
  });

  test('leaves out the quoted lines of a reply', () => {
    expect(
      emailLines({
        subject: 'Re: invoice',
        text: 'Thanks, paid now.\n\n> The payment failed.\n  > Can we have a call?'
      })
    ).toEqual(['Re: invoice', 'Thanks, paid now.']);
  });

  test('returns no line of an email without a subject and a text', () => {
    expect(emailLines({})).toEqual([]);
    expect(emailLines({ subject: ' ', text: '\n\n' })).toEqual([]);
  });

  test('takes the first lines only', () => {
    const lines = emailLines({
      subject: 'Long',
      text: Array.from({ length: 100 }, (_, i) => `Line ${i}`).join('\n')
    });

    expect(lines).toHaveLength(inboxConfig.MAIL_MAX_LINES);
    expect(lines[0]).toBe('Long');
  });
});

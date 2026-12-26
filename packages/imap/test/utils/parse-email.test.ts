import { parseEmail } from '../../utils/parse-email';

const email = (lines: string[]) => Buffer.from(lines.join('\r\n'));

describe('parse-email', () => {
  describe('parseEmail', () => {
    test('parses the parts of a plain email', async () => {
      const { message, files } = await parseEmail(
        email([
          'From: "Amazon.com" <ship-confirm@amazon.com>',
          'To: Me <me@example.com>, other@example.com',
          'Cc: copy@example.com',
          'Reply-To: support@amazon.com',
          'Subject: =?UTF-8?B?WW91ciBvcmRlciBoYXMgc2hpcHBlZCDwn5qa?=',
          'Message-ID: <order-1@amazon.com>',
          'Date: Fri, 01 May 2026 10:00:00 +0000',
          'X-Custom: a',
          'X-Custom: b',
          'Content-Type: text/plain; charset=utf-8',
          '',
          'Your package is on its way.'
        ])
      );

      expect(files).toEqual([]);
      expect(message).toEqual({
        kind: 'email',
        from: { address: 'ship-confirm@amazon.com', name: 'Amazon.com' },
        to: [
          { address: 'me@example.com', name: 'Me' },
          { address: 'other@example.com' }
        ],
        threadId: '<order-1@amazon.com>',
        subject: 'Your order has shipped 🚚',
        text: expect.stringContaining('Your package is on its way.'),
        email: {
          messageId: '<order-1@amazon.com>',
          cc: [{ address: 'copy@example.com' }],
          replyTo: [{ address: 'support@amazon.com' }],
          headers: expect.objectContaining({
            'x-custom': 'a\nb',
            subject: 'Your order has shipped 🚚'
          }),
          autoSubmitted: false
        },
        sentAt: new Date('2026-05-01T10:00:00.000Z')
      });
    });

    test('parses the bodies and the files of a multipart email', async () => {
      const { message, files } = await parseEmail(
        email([
          'From: shop@example.com',
          'To: me@example.com',
          'Subject: Invoice',
          'MIME-Version: 1.0',
          'Content-Type: multipart/mixed; boundary="outer"',
          '',
          '--outer',
          'Content-Type: multipart/alternative; boundary="inner"',
          '',
          '--inner',
          'Content-Type: text/plain; charset=utf-8',
          '',
          'Invoice attached',
          '--inner',
          'Content-Type: text/html; charset=utf-8',
          '',
          '<p>Invoice <img src="cid:logo@shop"> attached</p>',
          '--inner--',
          '--outer',
          'Content-Type: application/pdf; name="invoice.pdf"',
          'Content-Disposition: attachment; filename="invoice.pdf"',
          'Content-Transfer-Encoding: base64',
          '',
          Buffer.from('%PDF-1.4 invoice').toString('base64'),
          '--outer',
          'Content-Type: image/png',
          'Content-Disposition: inline',
          'Content-ID: <logo@shop>',
          'Content-Transfer-Encoding: base64',
          '',
          Buffer.from('png').toString('base64'),
          '--outer--',
          ''
        ])
      );

      expect(message.text).toContain('Invoice attached');
      expect(message.html).toContain('<p>Invoice');
      expect(message.attachments).toEqual([
        {
          id: '1',
          contentType: 'application/pdf',
          size: 16,
          filename: 'invoice.pdf'
        },
        { id: '2', contentType: 'image/png', size: 3, contentId: '<logo@shop>' }
      ]);
      expect(files.map(({ id, content }) => [id, content.toString()])).toEqual([
        ['1', '%PDF-1.4 invoice'],
        ['2', 'png']
      ]);
      expect(message.sentAt).toBeUndefined();
      expect(message.threadId).toBeUndefined();
      expect(message.email).toEqual({
        headers: expect.any(Object),
        autoSubmitted: false
      });
    });

    test('names the first email of a conversation as its thread', async () => {
      const thread = async (headers: string[]) =>
        (
          await parseEmail(
            email(['From: a@example.com', ...headers, '', 'Reply'])
          )
        ).message;

      expect(
        await thread([
          'Message-ID: <3@example.com>',
          'In-Reply-To: <2@example.com>',
          'References: <1@example.com> <2@example.com>'
        ])
      ).toMatchObject({
        threadId: '<1@example.com>',
        email: {
          messageId: '<3@example.com>',
          inReplyTo: '<2@example.com>',
          references: ['<1@example.com>', '<2@example.com>']
        }
      });
      expect(
        await thread([
          'Message-ID: <3@example.com>',
          'In-Reply-To: <2@example.com>'
        ])
      ).toMatchObject({ threadId: '<2@example.com>' });
    });

    test.each([
      ['Auto-Submitted: auto-replied', true],
      ['Auto-Submitted: no', false],
      ['Precedence: bulk', true],
      ['Precedence: first-class', false],
      ['List-Id: <news.example.com>', true],
      ['X-Autoreply: yes', true],
      ['X-Autorespond: yes', true]
    ])('tells an email a program sent by %s', async (header, expected) => {
      const { message } = await parseEmail(
        email(['From: a@example.com', header, '', 'Text'])
      );

      expect(message.email?.autoSubmitted).toBe(expected);
    });

    test('parses an email without a sender, a subject or a valid date', async () => {
      const { message } = await parseEmail(
        email([
          'Return-Path: <bounce@example.com>',
          'To: undisclosed-recipients:;',
          'Date: not a date',
          '',
          'Text'
        ])
      );

      expect(message.from).toEqual({ address: 'bounce@example.com' });
      expect(message.to).toEqual([]);
      expect(message.subject).toBeUndefined();
      expect(message.sentAt).toBeUndefined();

      const empty = await parseEmail(email(['X-Empty: 1', '', '']));
      expect(empty.message.from).toEqual({ address: '' });
    });

    test('keeps a header named like a property of every object as the sender wrote it', async () => {
      const { message } = await parseEmail(
        email([
          'From: a@example.com',
          'Constructor: evil',
          'toString: one',
          'toString: two',
          '__proto__: polluted',
          'hasOwnProperty: x',
          '',
          'Text'
        ])
      );

      const headers = message.email!.headers!;
      expect(headers.constructor).toBe('evil');
      expect(headers.tostring).toBe('one\ntwo');
      expect(Object.keys(headers)).not.toContain('__proto__');
      expect(Object.getPrototypeOf(headers)).toBe(Object.prototype);
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      // A header of the prototype is none of the email
      expect(message.email!.autoSubmitted).toBe(false);
    });

    test('takes the addresses of a group', async () => {
      const { message } = await parseEmail(
        email([
          'From: a@example.com',
          'To: Team: one@example.com, Two <two@example.com>;',
          '',
          'Text'
        ])
      );

      expect(message.to).toEqual([
        { address: 'one@example.com' },
        { address: 'two@example.com', name: 'Two' }
      ]);
    });
  });
});

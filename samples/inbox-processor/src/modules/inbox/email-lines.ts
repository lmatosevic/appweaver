import { inboxConfig } from './config';

/**
 * The lines an email is submitted as: its subject, then the lines of its text. The blank lines and the quoted ones
 * of a reply (`> ...`) are left out, and only the first `inbox.mailMaxLines` are taken.
 *
 * @param {Object} email - The subject and the text of the email.
 * @return {string[]} The lines, the subject first.
 */
export function emailLines(email: {
  subject?: string;
  text?: string;
}): string[] {
  return [email.subject ?? '', ...(email.text ?? '').split(/\r?\n/)]
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('>'))
    .slice(0, inboxConfig.MAIL_MAX_LINES);
}

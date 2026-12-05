import { appConfig, createLogger, TemplateEngine } from '@appweaver/common';
import {
  EmailService,
  inject,
  LocaleService,
  TranslationParams
} from '@appweaver/core';
import {
  paymentsConfig,
  paymentsEmailsConfig,
  paymentsSubscriptionsConfig
} from '../config';
import { PaymentEvent, PaymentEventType } from '../types';
import { formatAmount } from '../utils/money-util';
import { PaymentStore } from './payment-store';

const logger = createLogger('payments');

/** An email of the payments: its switch, its template and its translations. */
type PaymentEmail = {
  /** The key of the `payments.emails` config turning the email off */
  enabled: () => boolean;
  /** The template name without the format, i.e. `emails/payment-receipt` */
  template: string;
  /** The translation key of the email, i.e. `emails.payments.receipt` */
  key: string;
  /** The translation keys of the lines of the plain text email, each left out without its value */
  lines: string[];
  /** Whether the event sends the email, i.e. only a payment made while the customer is away */
  applies?: (event: PaymentEvent) => boolean;
};

const EMAILS: Partial<Record<PaymentEventType, PaymentEmail>> = {
  'payment.succeeded': {
    enabled: () => paymentsEmailsConfig.RECEIPT,
    template: 'emails/payment-receipt',
    key: 'emails.payments.receipt',
    lines: ['description', 'plan', 'reference', 'method', 'date', 'receipt']
  },
  'payment.failed': {
    enabled: () => paymentsEmailsConfig.FAILED,
    template: 'emails/payment-failed',
    key: 'emails.payments.failed',
    lines: ['description', 'plan', 'reason', 'retry']
  },
  'refund.succeeded': {
    enabled: () => paymentsEmailsConfig.REFUNDED,
    template: 'emails/payment-refunded',
    key: 'emails.payments.refunded',
    lines: ['description', 'reference', 'method', 'date']
  },
  'payment.requiresAction': {
    enabled: () => paymentsEmailsConfig.ACTION_REQUIRED,
    template: 'emails/payment-action-required',
    key: 'emails.payments.actionRequired',
    lines: ['description', 'plan', 'link'],
    // A payment the customer is making is confirmed on the page they are on
    applies: (event) => !!event.payment?.subscriptionId
  },
  'subscription.canceled': {
    enabled: () => paymentsEmailsConfig.SUBSCRIPTION_CANCELED,
    template: 'emails/subscription-canceled',
    key: 'emails.payments.subscriptionCanceled',
    lines: ['plan', 'date']
  },
  'subscription.trialWillEnd': {
    enabled: () => paymentsEmailsConfig.TRIAL_ENDING,
    template: 'emails/subscription-trial-ending',
    key: 'emails.payments.trialEnding',
    lines: ['plan', 'date']
  }
};

/**
 * Sends the email of an event of the payments to its customer, in their locale: the receipt of a payment, a failed
 * payment, a refund, a renewal the bank wants confirmed, a canceled subscription, a trial about to end. The email
 * is rendered from its template, the one of the application replacing the one of the module, otherwise as the plain
 * text of its translations. Nothing is sent without a mailer, an address of the customer or of the payment, or with
 * the email turned off in the `payments.emails` config.
 *
 * @param {PaymentEvent} event - The event, with the records it is about.
 * @return {Promise<boolean>} `true` when an email was queued.
 */
export async function sendPaymentEmail(event: PaymentEvent): Promise<boolean> {
  const email = EMAILS[event.type];
  const emailService = inject(EmailService, false);
  // A payment of a guest has no customer, only the address it was created with
  const to = event.customer?.email ?? event.payment?.email;
  if (
    !email ||
    !paymentsEmailsConfig.ENABLED ||
    !email.enabled() ||
    email.applies?.(event) === false ||
    !emailService ||
    !to
  ) {
    return false;
  }

  const localeService = inject(LocaleService);
  const locale = event.customer?.locale ?? undefined;
  const t = (key: string, params?: TranslationParams) =>
    localeService.translate(key, locale, params);
  const data = await emailData(event, locale ?? localeService.defaultLocale);
  const subject = t(`${email.key}.subject`, data);

  const engine = inject(TemplateEngine, false);
  const formats = engine
    ? await Promise.all(
        ['html', 'txt', 'subject'].map((format) =>
          engine.hasTemplate(`${email.template}.${format}`, locale)
        )
      )
    : [];
  if (formats[0] || formats[1]) {
    await emailService.sendEmail({
      to,
      template: email.template,
      data,
      locale,
      ...(formats[2] ? {} : { subject })
    });
  } else {
    await emailService.sendEmail({
      to,
      subject,
      text: [
        t('emails.greeting'),
        t(`${email.key}.message`, data),
        ...email.lines
          .filter((line) => data[line])
          .map(
            (line) => `${t(`emails.payments.labels.${line}`)}: ${data[line]}`
          ),
        `--\n${t('emails.footer', { appName: appConfig.NAME })}`
      ].join('\n\n')
    });
  }
  logger.debug({ event: event.id, type: event.type }, 'Payment email queued');
  return true;
}

/** The values of the templates and the translations of an email, the amounts and the dates formatted. */
async function emailData(
  event: PaymentEvent,
  locale: string
): Promise<Record<string, string>> {
  const store = new PaymentStore();
  const { payment, subscription, transaction, paymentMethod } = event;
  const plan = subscription?.planId
    ? await store.plans.findById(subscription.planId)
    : null;
  const invoice =
    event.invoice ??
    (payment && paymentsSubscriptionsConfig.ENABLED
      ? await store.invoices.find({ paymentId: payment.id })
      : null);
  const date = (value: Date | null | undefined) =>
    value
      ? new Intl.DateTimeFormat(locale, { dateStyle: 'long' }).format(value)
      : '';
  const money = transaction ?? payment;

  const data: Record<string, string> = {
    appName: appConfig.NAME,
    amount: money ? formatAmount(money.amount, money.currency, locale) : '',
    description: payment?.description ?? '',
    reference: payment?.reference ?? '',
    plan: plan?.name ?? plan?.key ?? subscription?.planKey ?? '',
    method: paymentMethod
      ? [paymentMethod.brand ?? paymentMethod.type, paymentMethod.last4]
          .filter(Boolean)
          .join(' •••• ')
      : '',
    reason: payment?.failureMessage ?? '',
    receipt: payment?.receiptUrl ?? '',
    link:
      invoice?.hostedUrl ?? paymentsConfig.SUCCESS_URL ?? appConfig.HOSTNAME,
    date: date(
      event.type === 'subscription.trialWillEnd'
        ? subscription?.trialEnd
        : event.type === 'subscription.canceled'
          ? (subscription?.endedAt ?? subscription?.currentPeriodEnd)
          : (transaction?.occurredAt ?? payment?.paidAt ?? event.createdAt)
    ),
    retry: date(invoice?.nextAttemptAt)
  };
  return data;
}

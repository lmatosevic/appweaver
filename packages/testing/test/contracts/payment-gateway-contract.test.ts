import { ErrorCode, PaymentError } from '@appweaver/common';
import {
  GatewayCustomer,
  GatewayCustomerInput,
  GatewayEvent,
  GatewayPayment,
  GatewayPaymentInput,
  GatewayRefund,
  GatewayRefundInput,
  PaymentGateway
} from '@appweaver/payments';
import { testPaymentGatewayContract } from '../../contracts/payment-gateway-contract';

/** A gateway of one-time payments only, with none of the optional capabilities: a given payment method is paid. */
class BasicGateway extends PaymentGateway {
  readonly capabilities = [];
  private readonly payments = new Map<string, GatewayPayment>();
  private readonly keys = new Map<string, string>();

  async createCustomer(input: GatewayCustomerInput): Promise<GatewayCustomer> {
    return { id: 'cus_1', ...input };
  }

  async updateCustomer(
    id: string,
    input: GatewayCustomerInput
  ): Promise<GatewayCustomer> {
    return { id, ...input };
  }

  async deleteCustomer(): Promise<void> {}

  async createPayment(input: GatewayPaymentInput): Promise<GatewayPayment> {
    const id = this.keys.get(input.idempotencyKey) ?? `pay_${this.keys.size}`;
    this.keys.set(input.idempotencyKey, id);
    const paid = !!input.paymentMethodId;
    const payment: GatewayPayment = this.payments.get(id) ?? {
      id,
      status: paid ? 'succeeded' : 'pending',
      amount: input.amount,
      currency: input.currency,
      amountCaptured: paid ? input.amount : 0,
      amountRefunded: 0,
      livemode: false,
      nextAction: paid
        ? { type: 'none' }
        : { type: 'redirect', url: `https://pay.test/${id}` },
      metadata: input.metadata ?? {},
      customerId: input.customerId,
      paymentMethodId: input.paymentMethodId
    };
    this.payments.set(id, payment);
    return { ...payment };
  }

  async getPayment(id: string): Promise<GatewayPayment> {
    const payment = this.payments.get(id);
    if (!payment) {
      throw new PaymentError(ErrorCode.PaymentRequestInvalid, 'No payment', {
        gateway: this.config.name
      });
    }
    return { ...payment };
  }

  async cancelPayment(id: string): Promise<GatewayPayment> {
    const payment = await this.getPayment(id);
    Object.assign(payment, {
      status: 'canceled',
      nextAction: { type: 'none' }
    });
    this.payments.set(id, payment);
    return payment;
  }

  async refundPayment(input: GatewayRefundInput): Promise<GatewayRefund> {
    const payment = await this.getPayment(input.paymentId);
    const amount = input.amount ?? payment.amountCaptured;
    this.payments.set(payment.id, { ...payment, amountRefunded: amount });
    return {
      id: `re_${payment.id}`,
      paymentId: payment.id,
      amount,
      currency: payment.currency,
      status: 'pending'
    };
  }

  async verifyWebhook(): Promise<GatewayEvent> {
    throw new PaymentError(ErrorCode.PaymentWebhookInvalid, 'Not signed', {
      gateway: this.config.name,
      reason: 'Not signed'
    });
  }

  async checkHealth() {
    return { success: true };
  }
}

testPaymentGatewayContract(
  'BasicGateway',
  () =>
    new BasicGateway({
      name: 'basic',
      driver: 'basic',
      timeout: 1000,
      maxRetries: 0,
      countries: [],
      currencies: []
    }),
  { currency: 'EUR', savedMethod: () => 'pm_1', priceId: () => 'price_1' }
);

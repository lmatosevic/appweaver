import twilio from 'twilio';
import { errorMessage, HealthCheckResult } from '@appweaver/common';
import { twilioConfig } from './config';

/** A client of the Twilio SDK. */
export type TwilioClient = ReturnType<typeof twilio>;

/** The base URL the SDK builds its requests for. */
const SDK_API_URL = 'https://api.twilio.com';

/** A request of the SDK, as it hands it to its HTTP client. */
type SdkRequest = {
  method: string;
  uri: string;
  username?: string;
  password?: string;
  headers?: Record<string, string>;
  params?: Record<string, unknown>;
  data?: Record<string, unknown>;
  timeout?: number;
};

/** The account a client calls the API as. */
export type TwilioAccount = {
  accountSid: string;
  authToken: string;
};

/** An error of the Twilio API, as the SDK throws it. */
export type TwilioRestError = Error & {
  status: number;
  code?: number;
};

/**
 * Creates a client of the Twilio SDK sending its requests with the `fetch` of the runtime, so the telemetry traces
 * them and a test replaces it, to the `sms.twilio.apiUrl`.
 *
 * @param {TwilioAccount} account - The account SID and its auth token.
 * @param {number} [timeout] - The milliseconds a request may take, the `sms.twilio.timeout` when missing.
 * @return {TwilioClient} The client.
 */
export function createTwilioClient(
  account: TwilioAccount,
  timeout?: number
): TwilioClient {
  return twilio(account.accountSid, account.authToken, {
    // The SDK calls only `request` of its HTTP client
    httpClient: {
      request: (request: SdkRequest) =>
        sendRequest({ ...request, timeout: request.timeout ?? timeout })
    } as never
  });
}

/** Tells whether an error is the answer of the Twilio API, rather than a failed request. */
export function isTwilioRestError(error: unknown): error is TwilioRestError {
  return (
    error instanceof Error &&
    typeof (error as { status?: unknown }).status === 'number'
  );
}

/** The `Authorization` header of an account. */
export function twilioAuthorization(account: TwilioAccount): string {
  return `Basic ${Buffer.from(`${account.accountSid}:${account.authToken}`).toString('base64')}`;
}

/** The URL of a request of the SDK on the configured API, i.e. a mock server. */
export function twilioApiUrl(uri: string): string {
  const base = twilioConfig.API_URL.replace(/\/$/, '');
  return uri.startsWith(SDK_API_URL)
    ? `${base}${uri.slice(SDK_API_URL.length)}`
    : uri;
}

/**
 * Checks the status of the Twilio platform on its status page, without a request to the account, so the probes cost
 * nothing. A major or critical outage reports it as down.
 */
export async function twilioStatus(): Promise<HealthCheckResult> {
  try {
    const response = await fetch(twilioConfig.STATUS_URL, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(twilioConfig.TIMEOUT)
    });
    if (!response.ok) {
      return {
        success: false,
        message: `Twilio status unavailable: ${response.statusText}`
      };
    }

    const { status } = (await response.json()) as {
      status?: { indicator?: string; description?: string };
    };
    const indicator = status?.indicator ?? 'none';
    return ['major', 'critical'].includes(indicator)
      ? { success: false, message: status?.description ?? indicator }
      : { success: true };
  } catch (e) {
    return { success: false, message: errorMessage(e) };
  }
}

/** The options by the names of the SDK, which are the ones of the API with a lowercase first letter. */
export function sdkOptions(
  options: Record<string, unknown> = {}
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(options).map(([key, value]) => [
      key.charAt(0).toLowerCase() + key.slice(1),
      value
    ])
  );
}

/** Masks the recipient number in an error message of Twilio, which is logged, i.e. `+385*******67`. */
export function maskNumber(message: string, number: string): string {
  return number.length > 6
    ? message.replaceAll(
        number,
        `${number.slice(0, 4)}${'*'.repeat(number.length - 6)}${number.slice(-2)}`
      )
    : message;
}

/** Sends a request of the SDK with `fetch`, answering it as its own HTTP client does. */
async function sendRequest(
  request: SdkRequest
): Promise<{ statusCode: number; body: unknown; headers: unknown }> {
  const url = new URL(twilioApiUrl(request.uri));
  for (const [key, value] of entries(request.params)) {
    url.searchParams.append(key, value);
  }
  const method = request.method.toUpperCase();
  const response = await fetch(url.toString(), {
    method,
    headers: {
      ...request.headers,
      ...(request.username && request.password
        ? {
            Authorization: twilioAuthorization({
              accountSid: request.username,
              authToken: request.password
            })
          }
        : {})
    },
    ...(request.data && method !== 'GET'
      ? { body: new URLSearchParams(entries(request.data)) }
      : {}),
    signal: AbortSignal.timeout(request.timeout ?? twilioConfig.TIMEOUT)
  });

  const text = await response.text().catch(() => '');
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    // An accepted request must not fail on its body, and a failed one names its status
    body = response.ok ? {} : { message: response.statusText };
  }
  return {
    statusCode: response.status,
    body,
    headers: Object.fromEntries(response.headers)
  };
}

/** The parameters of a request as text, a list repeated under its name. */
function entries(values: Record<string, unknown> = {}): [string, string][] {
  return Object.entries(values).flatMap(([key, value]) =>
    value === undefined || value === null
      ? []
      : [value]
          .flat()
          .map((item): [string, string] => [key, parameterText(item)])
  );
}

/** A parameter as the text Twilio reads: a date in ISO 8601, any other object as its JSON. */
function parameterText(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  return typeof value === 'object' && value !== null
    ? JSON.stringify(value)
    : String(value);
}

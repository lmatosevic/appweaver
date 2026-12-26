/** The base URL of the Slack Web API. */
export const SLACK_API_URL = 'https://slack.com/api';

/** The errors of Slack a later attempt may not fail with: an outage, a rate limit, a refused token. */
const UNAVAILABLE = new Set([
  'ratelimited',
  'rate_limited',
  'service_unavailable',
  'internal_error',
  'fatal_error',
  'request_timeout',
  'not_authed',
  'invalid_auth',
  'account_inactive',
  'token_revoked',
  'token_expired',
  'missing_scope',
  'no_permission',
  'access_denied',
  'ekm_access_denied',
  'team_access_not_granted',
  'two_factor_setup_required',
  'org_login_required',
  'enterprise_is_restricted',
  'not_allowed_token_type'
]);

/** What a call of the Web API is made with. */
export type SlackCallOptions = {
  /** The base URL of the API, i.e. of a mock server */
  apiUrl: string;
  /** The token of the app */
  token: string;
  /** The milliseconds the request may take */
  timeout: number;
};

/** The answer of a method of the Web API. */
export type SlackResponse = {
  ok: boolean;
  error?: string;
  response_metadata?: { next_cursor?: string };
};

/** A failed call of Slack: the error it answered with, or a request that got no answer. */
export class SlackApiError extends Error {
  constructor(
    message: string,
    /** The error of Slack, i.e. `channel_not_found`, the HTTP status of an answer without one */
    public readonly code?: string | number,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'SlackApiError';
  }

  /** Tells whether Slack could not be reached or refused the app, rather than this one request. */
  public get unavailable(): boolean {
    const { code } = this;
    return (
      code === undefined ||
      (typeof code === 'number'
        ? code >= 500 || [401, 403, 429].includes(code)
        : UNAVAILABLE.has(code))
    );
  }
}

/**
 * Calls a method of the Slack Web API with the `fetch` of the runtime, so the telemetry traces it. The arguments are
 * sent as a form, which every method takes, a list or an object as its JSON.
 *
 * @param {SlackCallOptions} options - The API, the token and the timeout.
 * @param {string} method - The method, i.e. `chat.postMessage`.
 * @param {Object} args - The arguments of the method, the ones without a value left out.
 * @return {Promise<T>} The answer of Slack.
 * @throws {SlackApiError} When the request fails or Slack answers with an error.
 */
export async function callSlack<T extends SlackResponse>(
  options: SlackCallOptions,
  method: string,
  args: Record<string, unknown> = {}
): Promise<T> {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(args)) {
    if (value !== undefined && value !== null) {
      body.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    }
  }

  let response: Response;
  try {
    response = await fetch(`${options.apiUrl.replace(/\/$/, '')}/${method}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${options.token}` },
      body,
      signal: AbortSignal.timeout(options.timeout)
    });
  } catch (e) {
    throw new SlackApiError(
      `${method} got no answer: ${e instanceof Error ? e.message : String(e)}`,
      undefined,
      { cause: e }
    );
  }

  const result = (await response.json().catch(() => undefined)) as
    | T
    | undefined;
  if (result?.ok) {
    return result;
  }
  // A rate limit and an outage are answered by their status, any other error by its name
  const code =
    typeof result?.error === 'string' && response.status !== 429
      ? result.error
      : response.status;
  throw new SlackApiError(`${method} answered ${code}`, code);
}

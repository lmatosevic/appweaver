# Errors

Appweaver separates the errors of the framework from their HTTP representation. The services, utilities, queues,
schedulers and every other part of the code throw an `AppweaverError`, which carries a stable `code` and the `details`
of the error but no HTTP status, so the same service behaves the same whether a route, a queue worker, a scheduled job
or a script calls it. Only the API layer maps the code to an HTTP status and responds with the
[RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem details of the error.

## Error response

Every error response has the `application/problem+json` content type and the same shape, so a client tells the error
cases apart by their `code` instead of parsing messages:

```json
{
  "type": "urn:appweaver:error:database-unique-violation",
  "title": "Unique constraint violation",
  "status": 409,
  "code": "DATABASE_UNIQUE_VIOLATION",
  "detail": "User with the same email already exists",
  "instance": "/api/users",
  "requestId": "req-3f",
  "errors": [
    {
      "field": "email",
      "rule": "unique",
      "message": "must be unique"
    }
  ],
  "details": {
    "model": "User",
    "fields": ["email"]
  }
}
```

| Member      | Description                                                                                                  |
| ----------- | ------------------------------------------------------------------------------------------------------------ |
| `type`      | URI of the problem type, the `APP_TYPE_BASE` config (`urn:appweaver`), `error` and the kebab-case code       |
| `title`     | Short summary of the error code, the same for every occurrence                                               |
| `status`    | HTTP status code of the response                                                                             |
| `code`      | The `ErrorCode` value (from `@appweaver/common`) or the code of an application error                         |
| `detail`    | Explanation of this occurrence of the error                                                                  |
| `instance`  | Path of the request, without the query string                                                                |
| `requestId` | Id of the request, matching the `reqId` of the server logs and the `X-Request-Id` response header            |
| `traceId`   | Id of the OpenTelemetry trace of the request, when it is traced (see [telemetry](./telemetry.md))            |
| `errors`    | Invalid fields of the request (`field`, `rule`, `message`, optional JSON `pointer`), when the error has them |
| `details`   | Details specific to the error code, i.e. the `fields` of a constraint violation or the `maxCount` of files   |

- A request failing the schema validation responds with `VALIDATION_FAILED` and an entry of `errors` per invalid field,
  i.e.
  `{ "field": "author.email", "rule": "format", "message": "must match format \"email\"", "pointer": "#/body/author/email" }`.
  A property the schema does not declare is an error too, never dropped:
  `{ "field": "filter.titel", "rule": "additionalProperties", "message": "is not allowed", "pointer": "#/querystring/filter/titel" }`.
- A failed validation reports every invalid field of the failing request part (params, body, then querystring), up to
  `SERVER_ERROR_RESPONSE_MAX_COUNT` errors (default `20`). With a count of `1` it stops at the first one. A value
  failing a union (a relation item that is an id, an inline update or an inline create, a filter value that is a plain
  value or a condition object) reports the errors of the shape it matches best, not one per shape tried, and type
  mismatches merge into one, i.e. "must be object or integer".
- A database constraint violation responds with a `DATABASE_*` code naming the violated fields, both in `details.fields`
  and in `errors`: unique (`409`), foreign key (`409`), not null, value too long, value out of range and invalid value
  (`400`). A value Prisma rejects before the query, i.e. a string in the filter of an `Int` field or an integer beyond
  64 bits, is an invalid value or a value out of range too, never a `500`. On SQL Server the fields of a unique
  violation are read from the constraint its message names.
- The `detail` of a database error is the framework message only, i.e. "User with the same email already exists".
  Set `SERVER_ERROR_DATABASE_MESSAGE_ENABLED` to append the message of the database in parentheses, in every
  environment, i.e. "(Unique constraint failed on the fields: (email))", without the query and code frame of the
  Prisma error. Outside production the `detail` of any other error is followed by the message of its cause.
- In production a 5xx response leaves out the `details`, and the `detail` of an unknown error is its title only.
- A response that already set a content type other than JSON, i.e. a file stream, receives the `detail` as plain text.
- A request matching no route responds with `ROUTE_NOT_FOUND`, and a rate limited one with `RATE_LIMITED` and the
  seconds to wait in `details.retryAfter`.
- The errors of Fastify and its plugins are converted into the class of their code, i.e. a too large upload into a
  `FileError` with `FILE_TOO_LARGE`.
- The 5xx errors are logged with their whole `cause` chain, the 4xx ones are not logged.

## Error classes

Every class extends the abstract `AppweaverError` of `@appweaver/common` and accepts only the codes of its module, by
their prefix:

| Class                | Package             | Codes            | Raised by                                                                                                    |
| -------------------- | ------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------ |
| `RequestError`       | `@appweaver/common` | request codes    | The API layer, or the application for a rejected request                                                     |
| `ConfigurationError` | `@appweaver/common` | `CONFIGURATION_` | Invalid configuration and model definitions                                                                  |
| `ApplicationError`   | `@appweaver/common` | any              | The application, with its own codes (see below)                                                              |
| `ContextError`       | `@appweaver/common` | `CONTEXT_`       | The dependency injection container                                                                           |
| `ModuleError`        | `@appweaver/common` | `MODULE_`        | The module discovery and the provider selection at startup                                                   |
| `DatabaseError`      | `@appweaver/common` | `DATABASE_`      | The database operations, translated from the Prisma errors                                                   |
| `ResourceError`      | `@appweaver/common` | `RESOURCE_`      | The resource services and their query, sort and relation inputs                                              |
| `AuthError`          | `@appweaver/common` | `AUTH_`          | The authentication and authorization                                                                         |
| `AccountError`       | `@appweaver/common` | `ACCOUNT_`       | The account and 2FA services (email and phone verification, password reset, 2FA methods)                     |
| `OAuth2Error`        | `@appweaver/common` | `OAUTH2_`        | The OAuth2 sign-in                                                                                           |
| `RecaptchaError`     | `@appweaver/common` | `RECAPTCHA_`     | The reCAPTCHA verification                                                                                   |
| `TurnstileError`     | `@appweaver/common` | `TURNSTILE_`     | The Cloudflare Turnstile verification                                                                        |
| `FileError`          | `@appweaver/common` | `FILE_`          | The file service and storage                                                                                 |
| `ExportError`        | `@appweaver/common` | `EXPORT_`        | The data export                                                                                              |
| `QueueError`         | `@appweaver/common` | `QUEUE_`         | The queues                                                                                                   |
| `MailerError`        | `@appweaver/common` | `MAILER_`        | A mailer, i.e. an email the SMTP server rejects, or the email service wrapping its error                     |
| `SmsError`           | `@appweaver/common` | `SMS_`           | An SMS sender, i.e. a message Twilio rejects, or the SMS service wrapping its error                          |
| `TemplateError`      | `@appweaver/common` | `TEMPLATE_`      | The template engine: a missing, unreadable or failing template                                               |
| `LocaleError`        | `@appweaver/common` | `LOCALE_`        | The locale service: an unreadable file or an invalid message                                                 |
| `LockError`          | `@appweaver/common` | `LOCK_`          | A lock that could not be acquired                                                                            |
| `TimeSeriesError`    | `@appweaver/common` | `TIMESERIES_`    | The time series service and stores: invalid points and queries                                               |
| `SpatialError`       | `@appweaver/common` | `SPATIAL_`       | The spatial fields: invalid geometries and spatial filters                                                   |
| `RealtimeError`      | `@appweaver/common` | `REALTIME_`      | The realtime connections: tickets, subscriptions, actions, streams and limits                                |
| `AiError`            | `@appweaver/common` | `AI_`            | The AI models: unknown models, missing capabilities, provider failures, invalid objects                      |
| `McpError`           | `@appweaver/common` | `MCP_`           | The MCP server: denied origins, invalid tool inputs, results too large, rate limits                          |
| `PaymentError`       | `@appweaver/common` | `PAYMENT_`       | The payments: declined payments, failed gateway requests, invalid states and webhooks                        |
| `BlockchainError`    | `@appweaver/common` | `BLOCKCHAIN_`    | The blockchain: unknown networks and wallets, failed node requests, reverted calls                           |
| `MessagingError`     | `@appweaver/common` | `MESSAGING_`     | The received and sent messages: unknown channels, unreachable providers, invalid webhooks, rejected messages |

```ts
import { ErrorCode } from '@appweaver/common';
import { ResourceError } from '@appweaver/common';

throw new ResourceError(ErrorCode.ResourceNotFound, 'Order not found', {
  model: 'Order',
  id
});
```

The constructor takes the code, the message, the `details` (typed per code by `ErrorDetailsMap`, optional for the codes
that require none) and the standard `ErrorOptions`, whose `cause` keeps the error it wraps. `error.is(code)` checks the
code and narrows the details, `isAppweaverError(error)` recognizes an error of any copy of the package, and
`JSON.stringify(error)` writes its `name`, `code`, `module`, `message`, `details` and the message of its `cause`.

## Error codes

The `ErrorCode` enum of `@appweaver/common` lists every code the framework raises, mapped to its HTTP status by
`errorHttpMap` of `@appweaver/web`:

| Code                                        | Status | Title                                              |
| ------------------------------------------- | ------ | -------------------------------------------------- |
| `INTERNAL_ERROR`                            | 500    | Internal server error                              |
| `VALIDATION_FAILED`                         | 400    | Validation failed                                  |
| `MALFORMED_REQUEST`                         | 400    | Malformed request                                  |
| `UNSUPPORTED_MEDIA_TYPE`                    | 415    | Unsupported media type                             |
| `PAYLOAD_TOO_LARGE`                         | 413    | Payload too large                                  |
| `ROUTE_NOT_FOUND`                           | 404    | Route not found                                    |
| `RATE_LIMITED`                              | 429    | Too many requests                                  |
| `REQUEST_FAILED`                            | 400    | Request failed                                     |
| `REQUEST_TIMEOUT`                           | 503    | Request timed out                                  |
| `CONFIGURATION_INVALID`                     | 500    | Invalid configuration                              |
| `CONTEXT_DEFINITION_MISSING`                | 500    | Missing context definition                         |
| `CONTEXT_DEFINITION_DUPLICATE`              | 500    | Duplicate context definition                       |
| `CONTEXT_SERVER_UNAVAILABLE`                | 500    | Server unavailable                                 |
| `CONTEXT_SHUTDOWN_TIMEOUT`                  | 500    | Shutdown timed out                                 |
| `MODULE_INVALID`                            | 500    | Invalid module                                     |
| `MODULE_MISSING`                            | 500    | Missing module                                     |
| `MODULE_DUPLICATE`                          | 500    | Duplicate module                                   |
| `MODULE_INCOMPATIBLE`                       | 500    | Incompatible module                                |
| `MODULE_PROVIDER_MISSING`                   | 500    | Missing provider                                   |
| `MODULE_PROVIDER_AMBIGUOUS`                 | 500    | Ambiguous provider                                 |
| `DATABASE_UNIQUE_VIOLATION`                 | 409    | Unique constraint violation                        |
| `DATABASE_FOREIGN_KEY_VIOLATION`            | 409    | Relation constraint violation                      |
| `DATABASE_NULL_VIOLATION`                   | 400    | Required field missing                             |
| `DATABASE_VALUE_TOO_LONG`                   | 400    | Value too long                                     |
| `DATABASE_VALUE_OUT_OF_RANGE`               | 400    | Value out of range                                 |
| `DATABASE_INVALID_VALUE`                    | 400    | Invalid value                                      |
| `DATABASE_RECORD_NOT_FOUND`                 | 404    | Record not found                                   |
| `DATABASE_WRITE_CONFLICT`                   | 409    | Write conflict                                     |
| `DATABASE_INVALID_TRANSACTION`              | 500    | Invalid transaction                                |
| `DATABASE_UNAVAILABLE`                      | 503    | Database unavailable                               |
| `DATABASE_OPERATION_FAILED`                 | 500    | Database operation failed                          |
| `RESOURCE_NOT_FOUND`                        | 404    | Resource not found                                 |
| `RESOURCE_FORBIDDEN`                        | 403    | Resource access forbidden                          |
| `RESOURCE_INVALID_SORT`                     | 400    | Invalid sort                                       |
| `RESOURCE_FILTER_TOO_COMPLEX`               | 400    | Filter too complex                                 |
| `RESOURCE_INVALID_AGGREGATE`                | 400    | Invalid aggregation                                |
| `RESOURCE_INVALID_CURSOR`                   | 400    | Invalid pagination cursor                          |
| `RESOURCE_OFFSET_TOO_LARGE`                 | 400    | Page offset too large                              |
| `RESOURCE_PRECONDITION_FAILED`              | 412    | Resource changed since it was read                 |
| `RESOURCE_INVALID_QUERY_PARAMETER`          | 400    | Invalid query parameter                            |
| `RESOURCE_INVALID_RELATION`                 | 400    | Invalid relation                                   |
| `RESOURCE_DELETE_RESTRICTED`                | 409    | Delete restricted                                  |
| `AUTH_UNAUTHORIZED`                         | 401    | Unauthorized                                       |
| `AUTH_INVALID_CREDENTIALS`                  | 401    | Invalid credentials                                |
| `AUTH_INVALID_HEADER`                       | 401    | Invalid authorization header                       |
| `AUTH_INVALID_TOKEN`                        | 401    | Invalid token                                      |
| `AUTH_TOKEN_EXPIRED`                        | 401    | Token expired                                      |
| `AUTH_REFRESH_TOKEN_REUSED`                 | 401    | Refresh token used again                           |
| `AUTH_FORBIDDEN`                            | 403    | Forbidden                                          |
| `AUTH_SCOPE_FORBIDDEN`                      | 403    | Token scope forbidden                              |
| `AUTH_CSRF_INVALID`                         | 403    | CSRF token missing or invalid                      |
| `AUTH_USER_NOT_FOUND`                       | 400    | User not found or disabled                         |
| `AUTH_PASSWORD_DISABLED`                    | 403    | Password authentication disabled                   |
| `AUTH_PASSWORD_INVALID`                     | 403    | Invalid password                                   |
| `AUTH_PASSWORD_WEAK`                        | 400    | Password too weak                                  |
| `AUTH_PASSWORD_REQUIRED`                    | 401    | Password confirmation required                     |
| `AUTH_API_KEY_MISSING`                      | 401    | API key missing                                    |
| `AUTH_API_KEY_INVALID`                      | 401    | Invalid API key                                    |
| `AUTH_API_KEY_EXPIRED`                      | 403    | API key expired                                    |
| `AUTH_API_KEY_PERMISSION_DENIED`            | 403    | API key permission denied                          |
| `AUTH_PROXY_AUTHENTICATION_REQUIRED`        | 407    | Proxy authentication required                      |
| `AUTH_INVALID_REDIRECT_URL`                 | 400    | Invalid redirect URL                               |
| `ACCOUNT_FEATURE_UNAVAILABLE`               | 501    | Account feature unavailable                        |
| `ACCOUNT_EMAIL_ALREADY_VERIFIED`            | 409    | Email already verified                             |
| `ACCOUNT_PASSWORD_NOT_SET`                  | 403    | Password not set                                   |
| `ACCOUNT_EMAIL_NOT_VERIFIED`                | 403    | Email not verified                                 |
| `ACCOUNT_PHONE_NOT_VERIFIED`                | 403    | Phone number not verified                          |
| `ACCOUNT_PHONE_ALREADY_VERIFIED`            | 409    | Phone number already verified                      |
| `ACCOUNT_PHONE_NOT_SET`                     | 400    | Phone number not set                               |
| `ACCOUNT_TWO_FACTOR_METHOD_UNAVAILABLE`     | 400    | 2FA method unavailable                             |
| `ACCOUNT_TWO_FACTOR_METHOD_NOT_ENABLED`     | 400    | 2FA method not enabled                             |
| `ACCOUNT_TWO_FACTOR_METHOD_ALREADY_ENABLED` | 409    | 2FA method already enabled                         |
| `ACCOUNT_TWO_FACTOR_CODE_INVALID`           | 400    | Invalid 2FA code                                   |
| `ACCOUNT_TWO_FACTOR_TOO_MANY_ATTEMPTS`      | 429    | Too many 2FA attempts                              |
| `OAUTH2_PROVIDER_ERROR`                     | 502    | OAuth2 provider error                              |
| `OAUTH2_EMAIL_UNAVAILABLE`                  | 403    | OAuth2 email unavailable                           |
| `OAUTH2_EMAIL_UNVERIFIED`                   | 403    | OAuth2 email unverified                            |
| `OAUTH2_REGISTRATION_DISABLED`              | 403    | OAuth2 registration disabled                       |
| `OAUTH2_ACCOUNT_CONFLICT`                   | 409    | OAuth2 account linked to another user              |
| `OAUTH2_USER_REJECTED`                      | 403    | OAuth2 user rejected                               |
| `RECAPTCHA_MISSING`                         | 400    | reCAPTCHA missing                                  |
| `RECAPTCHA_INVALID`                         | 400    | Invalid reCAPTCHA                                  |
| `RECAPTCHA_ACTION_MISMATCH`                 | 403    | reCAPTCHA action mismatch                          |
| `RECAPTCHA_LOW_SCORE`                       | 403    | reCAPTCHA low score                                |
| `RECAPTCHA_UNAVAILABLE`                     | 502    | reCAPTCHA unavailable                              |
| `TURNSTILE_MISSING`                         | 400    | Turnstile missing                                  |
| `TURNSTILE_INVALID`                         | 400    | Invalid Turnstile                                  |
| `TURNSTILE_ACTION_MISMATCH`                 | 403    | Turnstile action mismatch                          |
| `TURNSTILE_UNAVAILABLE`                     | 502    | Turnstile unavailable                              |
| `FILE_NOT_FOUND`                            | 404    | File not found                                     |
| `FILE_FORBIDDEN`                            | 403    | File access forbidden                              |
| `FILE_FIELD_NOT_FOUND`                      | 400    | File field not found                               |
| `FILE_UNSUPPORTED_TYPE`                     | 415    | Unsupported file type                              |
| `FILE_TOO_LARGE`                            | 413    | File too large                                     |
| `FILE_LIMIT_EXCEEDED`                       | 400    | File limit exceeded                                |
| `FILE_INVALID_PATH`                         | 400    | Invalid file path                                  |
| `FILE_NONE_PROVIDED`                        | 400    | No files provided                                  |
| `FILE_UPLOAD_FAILED`                        | 400    | File upload failed                                 |
| `FILE_DELETE_FAILED`                        | 400    | File delete failed                                 |
| `FILE_STORAGE_ERROR`                        | 500    | File storage error                                 |
| `FILE_VERSION_NOT_FOUND`                    | 404    | File version not found                             |
| `FILE_VERSIONING_DISABLED`                  | 400    | File versioning disabled                           |
| `FILE_REPLACE_TARGET_INVALID`               | 400    | Invalid file to replace                            |
| `FILE_PROCESSING_FAILED`                    | 422    | File processing failed                             |
| `FILE_PROCESSOR_ERROR`                      | 500    | File processor error                               |
| `FILE_NOT_READY`                            | 409    | File not ready                                     |
| `EXPORT_FAILED`                             | 500    | Export failed                                      |
| `QUEUE_CLOSED`                              | 503    | Queue closed                                       |
| `QUEUE_UNAVAILABLE`                         | 503    | Queue unavailable                                  |
| `QUEUE_JOB_TIMEOUT`                         | 504    | Queue job timed out                                |
| `MAILER_SEND_FAILED`                        | 502    | Email sending failed                               |
| `MAILER_SENDER_MISSING`                     | 500    | Email sender missing                               |
| `SMS_SEND_FAILED`                           | 502    | SMS sending failed                                 |
| `TEMPLATE_NOT_FOUND`                        | 500    | Template not found                                 |
| `TEMPLATE_RENDER_FAILED`                    | 500    | Template rendering failed                          |
| `TEMPLATE_LOAD_FAILED`                      | 500    | Template loading failed                            |
| `TEMPLATE_PREVIEW_NOT_FOUND`                | 404    | Template preview not found                         |
| `LOCALE_LOAD_FAILED`                        | 500    | Locale loading failed                              |
| `LOCK_NOT_ACQUIRED`                         | 503    | Resource is locked                                 |
| `MEMORY_UNAVAILABLE`                        | 503    | Memory unavailable                                 |
| `MEMORY_VALUE_INVALID`                      | 500    | Memory value invalid                               |
| `TIMESERIES_NOT_ENABLED`                    | 404    | Time series not enabled                            |
| `TIMESERIES_INVALID_FIELD`                  | 400    | Invalid time series field                          |
| `TIMESERIES_INVALID_VALUE`                  | 400    | Invalid time series value                          |
| `TIMESERIES_INVALID_TIME`                   | 400    | Invalid time series point time                     |
| `TIMESERIES_INVALID_RANGE`                  | 400    | Invalid time series range                          |
| `TIMESERIES_INVALID_BUCKET`                 | 400    | Invalid time series bucket                         |
| `TIMESERIES_INVALID_AGGREGATE`              | 400    | Invalid time series aggregate                      |
| `TIMESERIES_TOO_MANY_POINTS`                | 413    | Too many time series points                        |
| `TIMESERIES_TOO_MANY_RESOURCES`             | 400    | Too many time series resources                     |
| `TIMESERIES_FORBIDDEN`                      | 403    | Time series access forbidden                       |
| `TIMESERIES_UNSUPPORTED`                    | 501    | Time series operation not supported                |
| `SPATIAL_INVALID_GEOMETRY`                  | 400    | Invalid geometry                                   |
| `SPATIAL_INVALID_FILTER`                    | 400    | Invalid spatial filter                             |
| `SPATIAL_TOO_MANY_CANDIDATES`               | 400    | Too many spatial matches                           |
| `REALTIME_TICKET_INVALID`                   | 401    | Invalid realtime ticket                            |
| `REALTIME_CHANNEL_UNKNOWN`                  | 404    | Unknown realtime channel                           |
| `REALTIME_SUBSCRIPTION_DENIED`              | 403    | Realtime subscription denied                       |
| `REALTIME_SUBSCRIPTION_LIMIT`               | 429    | Too many realtime subscriptions                    |
| `REALTIME_ACTION_UNKNOWN`                   | 404    | Unknown realtime action                            |
| `REALTIME_ACTION_DENIED`                    | 403    | Realtime action denied                             |
| `REALTIME_PAYLOAD_INVALID`                  | 400    | Invalid realtime payload                           |
| `REALTIME_MESSAGE_INVALID`                  | 400    | Invalid realtime message                           |
| `REALTIME_CONNECTION_LIMIT`                 | 429    | Too many realtime connections                      |
| `REALTIME_RATE_LIMITED`                     | 429    | Realtime messages rate limited                     |
| `REALTIME_TRANSPORT_DISABLED`               | 404    | Realtime transport disabled                        |
| `REALTIME_STREAM_NOT_FOUND`                 | 404    | Realtime stream not found                          |
| `REALTIME_STREAM_ENDED`                     | 409    | Realtime stream ended                              |
| `REALTIME_STREAM_LOST`                      | 503    | Realtime stream lost                               |
| `REALTIME_STREAM_ACCEPT`                    | 406    | Realtime stream not accepted                       |
| `REALTIME_INPUT_LIMIT`                      | 413    | Realtime input too large                           |
| `REALTIME_SHUTTING_DOWN`                    | 503    | Realtime server shutting down                      |
| `AI_MODEL_UNKNOWN`                          | 500    | AI model unknown                                   |
| `AI_REQUEST_INVALID`                        | 400    | Invalid AI request                                 |
| `AI_CAPABILITY_UNSUPPORTED`                 | 400    | AI capability not supported by the model           |
| `AI_REQUEST_FAILED`                         | 502    | AI request failed                                  |
| `AI_AUTH_FAILED`                            | 502    | AI provider authentication failed                  |
| `AI_RATE_LIMITED`                           | 429    | AI provider rate limited                           |
| `AI_TIMEOUT`                                | 504    | AI request timed out                               |
| `AI_PROVIDER_UNAVAILABLE`                   | 503    | AI provider unavailable                            |
| `AI_CONTEXT_LENGTH_EXCEEDED`                | 422    | AI context length exceeded                         |
| `AI_OUTPUT_INVALID`                         | 502    | Invalid AI model output                            |
| `MCP_ORIGIN_DENIED`                         | 403    | MCP origin denied                                  |
| `MCP_INPUT_INVALID`                         | 400    | Invalid MCP tool input                             |
| `MCP_RESULT_TOO_LARGE`                      | 413    | MCP tool result too large                          |
| `MCP_RATE_LIMITED`                          | 429    | MCP rate limit exceeded                            |
| `PAYMENT_GATEWAY_UNKNOWN`                   | 500    | Payment gateway unknown                            |
| `PAYMENT_GATEWAY_FAILED`                    | 502    | Payment gateway request failed                     |
| `PAYMENT_GATEWAY_UNAVAILABLE`               | 503    | Payment gateway unavailable                        |
| `PAYMENT_REQUEST_INVALID`                   | 400    | Invalid payment request                            |
| `PAYMENT_CAPABILITY_UNSUPPORTED`            | 501    | Payment capability not supported by the gateway    |
| `PAYMENT_DECLINED`                          | 402    | Payment declined                                   |
| `PAYMENT_NOT_FOUND`                         | 404    | Payment not found                                  |
| `PAYMENT_INVALID_STATE`                     | 409    | Invalid payment state                              |
| `PAYMENT_AMOUNT_INVALID`                    | 400    | Invalid payment amount                             |
| `PAYMENT_CURRENCY_UNSUPPORTED`              | 400    | Payment currency not supported                     |
| `PAYMENT_REFUND_EXCEEDED`                   | 409    | Refund exceeds the refundable amount               |
| `PAYMENT_METHOD_NOT_FOUND`                  | 404    | Payment method not found                           |
| `PAYMENT_PLAN_UNKNOWN`                      | 404    | Payment plan unknown                               |
| `PAYMENT_SUBSCRIPTION_NOT_FOUND`            | 404    | Subscription not found                             |
| `PAYMENT_SUBSCRIPTIONS_DISABLED`            | 501    | Subscriptions disabled                             |
| `PAYMENT_WEBHOOK_INVALID`                   | 400    | Invalid payment webhook                            |
| `BLOCKCHAIN_NETWORK_UNKNOWN`                | 500    | Blockchain network unknown                         |
| `BLOCKCHAIN_WALLET_UNKNOWN`                 | 500    | Blockchain wallet unknown                          |
| `BLOCKCHAIN_CONTRACT_UNKNOWN`               | 500    | Blockchain contract unknown                        |
| `BLOCKCHAIN_CAPABILITY_UNSUPPORTED`         | 501    | Blockchain capability not supported by the network |
| `BLOCKCHAIN_REQUEST_INVALID`                | 400    | Invalid blockchain request                         |
| `BLOCKCHAIN_ADDRESS_INVALID`                | 400    | Invalid blockchain address                         |
| `BLOCKCHAIN_AMOUNT_INVALID`                 | 400    | Invalid blockchain amount                          |
| `BLOCKCHAIN_REQUEST_FAILED`                 | 502    | Blockchain request failed                          |
| `BLOCKCHAIN_NETWORK_UNAVAILABLE`            | 503    | Blockchain network unavailable                     |
| `BLOCKCHAIN_INSUFFICIENT_FUNDS`             | 409    | Insufficient funds                                 |
| `BLOCKCHAIN_CONTRACT_REVERTED`              | 409    | Contract call reverted                             |
| `BLOCKCHAIN_LIMIT_EXCEEDED`                 | 403    | Wallet transaction limit exceeded                  |
| `BLOCKCHAIN_TRANSACTION_NOT_FOUND`          | 404    | Blockchain transaction not found                   |
| `BLOCKCHAIN_TRANSACTION_FAILED`             | 409    | Blockchain transaction failed                      |
| `BLOCKCHAIN_TRANSACTION_TIMEOUT`            | 504    | Blockchain transaction not confirmed in time       |
| `BLOCKCHAIN_SIGNATURE_INVALID`              | 401    | Invalid wallet signature                           |
| `BLOCKCHAIN_WALLET_NOT_LINKED`              | 404    | Wallet not linked to a user                        |
| `BLOCKCHAIN_WALLET_LINKED`                  | 409    | Wallet linked to another user                      |
| `BLOCKCHAIN_WALLET_REQUIRED`                | 409    | Wallet is the only sign-in of the user             |
| `MESSAGING_CHANNEL_UNKNOWN`                 | 500    | Messaging channel unknown                          |
| `MESSAGING_CAPABILITY_UNSUPPORTED`          | 501    | Messaging capability not supported by the channel  |
| `MESSAGING_CHANNEL_UNAVAILABLE`             | 503    | Messaging channel unavailable                      |
| `MESSAGING_REQUEST_FAILED`                  | 502    | Messaging request failed                           |
| `MESSAGING_WEBHOOK_INVALID`                 | 400    | Invalid messaging webhook                          |
| `MESSAGING_MESSAGE_NOT_FOUND`               | 404    | Message not found                                  |
| `MESSAGING_MESSAGE_INVALID`                 | 400    | Invalid message                                    |
| `MESSAGING_SEND_FAILED`                     | 502    | Message sending failed                             |

`REQUEST_FAILED` keeps the 4xx status of an error a Fastify plugin raised with no code of its own.

The `PAYMENT_*` codes and their `details` (the `gateway`, the `declineCode` of a refused card, the `refundable`
amount) are described with the [payments](./payments.md#errors).

The `BLOCKCHAIN_*` codes and their `details` (the `network` and the `operation`, the `reason` of a reverted call or
of a refused wallet signature) are described with the [blockchain](./blockchain.md#errors).

The `MESSAGING_*` codes and their `details` (the `channel` and its `driver`, the `providerCode` of a refused request,
the `reason` of an invalid webhook or of a message that cannot be sent) are described with the [messaging](./messaging.md#errors).

## Throwing errors in the application

Throw the framework error that fits from a service hook, a policy or a custom route, so the response and the OpenAPI
documentation stay consistent:

```ts
import { ErrorCode, RequestError } from '@appweaver/common';
import { ResourceError } from '@appweaver/common';
import { createPolicy, createService } from '@appweaver/data';

export default createService({
  modelName: 'Position',
  beforeCreate: (data) => {
    if (data.salaryMin > data.salaryMax) {
      throw new RequestError(
        ErrorCode.ValidationFailed,
        'salaryMin cannot exceed salaryMax',
        {
          errors: [
            {
              field: 'salaryMin',
              rule: 'max',
              message: 'cannot exceed salaryMax'
            }
          ]
        }
      );
    }
  }
});

export const policy = createPolicy({
  modelName: 'User',
  writeRestrictions: (user, data, action) => {
    if (!user || data.id !== user.id) {
      throw new ResourceError(
        ErrorCode.ResourceForbidden,
        'Only the own profile can be changed',
        {
          model: 'User',
          action
        }
      );
    }
    return null;
  }
});
```

Leave the unique and the other constraints to the database: the resource services translate a violation into a
`DatabaseError` naming the model fields (a foreign key column as its relation, i.e. `author` for `authorId`), so
there is no need to look a value up before creating a record. A record removed after it was read, i.e. by a
concurrent delete, is a `RESOURCE_NOT_FOUND` of the service. Code calling the Prisma client directly translates its
errors the same way with `toDatabaseError`, which returns any other error as it is:

```ts
import { toDatabaseError } from '@appweaver/data';

try {
  await db.order.update({ where: { id }, data });
} catch (e) {
  throw toDatabaseError(e, 'Order'); // i.e. DATABASE_RECORD_NOT_FOUND
}
```

### Application error codes

Register the errors of the application with `defineErrors`, which maps each to its HTTP status and title, and throw
them with an `ApplicationError`. The errors are named in PascalCase like the members of `ErrorCode`, and the code of
each is derived from its name, i.e. `OUT_OF_STOCK` for `OutOfStock` (typed as that literal), unless the mapping gives
one with `code`. Define them in a module of their own and import the returned codes where they are used, so they are
registered before any route documents them:

```ts
// src/errors.ts
import { defineErrors } from '@appweaver/common';

export const ShopErrors = defineErrors({
  OutOfStock: { status: 409, title: 'Product out of stock' },
  CouponInvalid: { status: 400, title: 'Invalid coupon' }
});
```

```ts
import { ApplicationError } from '@appweaver/common';
import { ShopErrors } from '@/errors';

throw new ApplicationError(
  ShopErrors.OutOfStock,
  `Only ${product.stock} left of ${product.name}`,
  {
    productId: product.id
  }
);
```

A name not in PascalCase, a name or a code of the framework, one registered again with another mapping, or a status
outside 400-599 is rejected with a `ConfigurationError`. The OpenAPI specification names the members of its error code
enum after them (`x-enum-varnames`), so the generated client declares `ErrorCode.OutOfStock` the same way as
`ErrorCode.ResourceNotFound`. An `ApplicationError` with an unregistered code responds with a 500 status and logs a
warning.

## Documenting the errors of a route

Every route of the framework documents the errors it can respond with, one response per status narrowing the `code` of
the `ProblemDetails` schema to the codes of that status. Custom routes do the same with `errorResponses`, which always
adds the validation, malformed request, rate limit and internal errors, and `registerRoute` adds the authentication,
reCAPTCHA and Turnstile errors of the route:

```ts
import { ErrorCode } from '@appweaver/common';
import { errorResponses, registerRoute } from '@appweaver/web';
import { ShopErrors } from '@/errors';

registerRoute((router) => {
  router.post(
    '/checkout',
    {
      schema: {
        response: {
          201: Type.Ref('OrderSingle'),
          ...errorResponses(
            ShopErrors.OutOfStock,
            ShopErrors.CouponInvalid,
            ErrorCode.ResourceNotFound
          )
        }
      }
    },
    handler
  );
});
```

`errorResponses` rejects a code that is not registered. The route itself declares a `4xx` and a `5xx` response referring
to the `ProblemDetails` schema, listing the codes of each status in the `x-appweaver-errors` extension. The server
moves them out of the route before compiling its serializers, since the error handler builds the problem details itself,
which keeps the start of the server fast. The OpenAPI document expands them into a response per status narrowing the
`code` to its codes, and shares the identical ones between the operations under `components.responses`, each
operation referring to them. A response of a single code is named after it (i.e. `ResourceNotFoundError`), and one of
several after its status and a hash of its codes (i.e. `BadRequestError_1a2b3c`), so a name changes only with its own
codes.

The `code` of the `ProblemDetails` schema is an enum of every framework code and every application code registered
with `defineErrors` before the server is created, i.e. by the application modules. The generated client exports it as
`ErrorCode`, with `isApiError` and `client.isRouteError` typing a caught error by the codes of the API or of a route
(see [client.md](./client.md#error-handling)).

## Handling errors outside the API

A queue worker, a scheduled job or a script catches the errors by their code:

```ts
import { ErrorCode, isAppweaverError } from '@appweaver/common';

try {
  await injectService('Order').update(id, { status: 'Shipped' });
} catch (e) {
  if (isAppweaverError(e) && e.is(ErrorCode.DatabaseWriteConflict)) {
    // retry
  }
  throw e;
}
```

The `retries` option of `runTransaction` retries the `DATABASE_WRITE_CONFLICT` errors itself.

## Adding a framework error code

1. Add the member to `ErrorCode` in `packages/common/errors/error-code.ts`, prefixed with its module.
2. Add its details to `ErrorDetailsMap` in `packages/common/errors/error-details.ts`, unless it carries none.
3. Map it in `errorHttpMap` of `packages/web/errors/error-http-map.ts` (a missing mapping fails to compile).
4. List it in the `errorResponses` of the routes that can respond with it, and in the table above.

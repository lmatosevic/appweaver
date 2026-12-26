<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The testing helpers of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/testing" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/testing.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/testing.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/testing" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/testing.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/testing.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/testing` holds the test helpers of [Appweaver](https://github.com/lmatosevic/appweaver), shared by the
framework packages, the module packages and the applications:

- **Helpers** resetting the application context, stubbing the database, recording the telemetry and calling the MCP
  server and the authentication pages of an application in a test
- **Contract suites** testing a driver against the behavior every driver of its contract shares, so a driver of
  your own (a storage, a mailer, a payment gateway, ...) is tested like the ones of the framework

## Installation

```sh
npm install -D @appweaver/testing
```

A module package created with `npm create @appweaver module` already has it.

## Helpers

| Helper                              | Use                                                                                                                                                                                             |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `resetContext()`                    | Clears the application context between tests                                                                                                                                                    |
| `linkModels()`                      | Links the models defined in a test                                                                                                                                                              |
| `createDatabaseStub(modelNames)`    | Records the queries of a stubbed Prisma client                                                                                                                                                  |
| `prismaError(code)`                 | Creates a known error of Prisma, i.e. the unique constraint violation                                                                                                                           |
| `recordTelemetry()`                 | Registers an in-memory OpenTelemetry SDK, to read the spans and the metrics the code records                                                                                                    |
| `createMcpClient(inject, options?)` | Lists and calls the tools of the MCP server of `@appweaver/mcp` as the user of the given headers                                                                                                |
| `createPageClient(inject)`          | Drives the authentication pages of `@appweaver/web` like a browser: it keeps the cookie their forms are bound to, and `submit(page, fields)` posts the form of a page with its single-use state |
| `runTestsAsAnonymous()`             | Called at the top level of a test file, runs its `test` and `it` in an anonymous request, so the policies apply                                                                                 |
| `sourceLoggerNames(directory)`      | Lists the `createLogger` names of a source directory, the `loggers` of a manifest are checked against                                                                                           |
| `cliConventionViolations(program)`  | Lists the violations of the CLI conventions by a Commander program                                                                                                                              |

```ts
import { recordTelemetry, resetContext, TelemetryRecorder } from '@appweaver/testing';

let telemetry: TelemetryRecorder;

beforeEach(() => (telemetry = recordTelemetry()));
afterEach(async () => {
  await telemetry.stop();
  resetContext();
});

test('traces the import', async () => {
  await importOrders();

  expect(telemetry.span('orders import').attributes).toMatchObject({
    'orders.count': 3
  });
});
```

```ts
import { createMcpClient } from '@appweaver/testing';

const mcp = createMcpClient((request) => app.server.inject(request), {
  headers: { 'x-api-key': apiKey }
});
const { structuredContent } = await mcp.callTool('order_find', { id: 1 });
```

`runTestsAsAnonymous()` wraps the globals of Jest or Vitest (with `globals: true`), and throws under Bun, which gives
them to the test files alone: there, a test runs its calls in `runAs(null, fn)` of `@appweaver/core`.

## Contract suites

Call the suite of the driver's contract at the top level of a test file, with the name of the driver and a function
creating it. Every test gets a fresh instance:

```ts
// test/gcs-storage.test.ts
import { configOverrides } from '@appweaver/common';
import { testStorageContract } from '@appweaver/testing';
import { GcsStorage } from '../src/gcs-storage';

configOverrides.STORAGE_GCS_BUCKET = 'contract-tests';

testStorageContract('GcsStorage', () => new GcsStorage());
```

| Suite                          | Contract           | Tests                                                                                                                                                                                                                                                                                                    |
| ------------------------------ | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `testMemoryContract`           | `Memory`           | Values and their expiry, `exists` and `delete`, key patterns, locks, health                                                                                                                                                                                                                              |
| `testPubSubContract`           | `PubSub`           | A message delivered to every subscriber of its channel as a JSON copy, removed subscriptions, a failed subscriber                                                                                                                                                                                        |
| `testStorageContract`          | `Storage`          | Storing and streaming a file and a byte range, `exists`, `delete`, `url`, health                                                                                                                                                                                                                         |
| `testQueueContract`            | `Queue`            | A job processed by a worker and its result, a failed job, closing a queue, health                                                                                                                                                                                                                        |
| `testSchedulerContract`        | `Scheduler`        | Adding, starting, stopping and removing a job, an unknown job id                                                                                                                                                                                                                                         |
| `testMailerContract`           | `Mailer`           | Sending an email with every field of the contract, the name of its health check, health                                                                                                                                                                                                                  |
| `testSmsContract`              | `SmsSender`        | Sending a text message with and without a sender, the name of its health check, health                                                                                                                                                                                                                   |
| `testTimeSeriesContract`       | `TimeSeries`       | Writing and merging points, ranges, ordering, every aggregate by bucket, deleting a range, health                                                                                                                                                                                                        |
| `testAiDriverContract`         | `AiDriver`         | A text answer, tool calls and their results, the JSON mode, streams, embeddings, capabilities, health                                                                                                                                                                                                    |
| `testPaymentGatewayContract`   | `PaymentGateway`   | Customers, a payment and its idempotency key, cancel, checkout, setup, prices, portal, webhook signatures, health; a charge, capture, refund, saved methods and a subscription with the `savedMethod` and `priceId` hooks                                                                                |
| `testBlockchainDriverContract` | `BlockchainDriver` | Addresses, generated keys and the accounts of their private key and mnemonic, message signatures, sign-in messages, typed data, the calls of a missing capability, without a node; the account of an outside signer with the `signer` hook; a transaction signed, then broadcast, with the `funded` hook |
| `testMessageChannelContract`   | `MessageChannel`   | The capabilities and the calls of a capability the driver does not declare (`MESSAGING_CAPABILITY_UNSUPPORTED`), the health check; with its `deliver` hook, the messages pulled from a cursor in pages, read newest first and watched; with its `outbound` message, a sent message                                                                    |

The suites use the `describe`, `test`, `beforeEach`, `afterEach` and `expect` globals, so they run under Jest, Vitest
(with `globals: true`) and Bun (from its `bun:test` module, since Bun gives them to the test files alone). The drivers
of the framework run them too (`InMemory`, `RedisMemory`, `MemoryPubSub`, `RedisPubSub`, `FilesystemStorage`,
`MemoryQueue`, `CronScheduler`, `JsonMailer`, `SmtpMailer`, `JsonSms`, `TwilioSms`, `MemoryTimeSeries`,
`DatabaseTimeSeries`, `TimescaleTimeSeries`, `MockAiDriver`, `OpenAiDriver`, `FakePaymentGateway`, `StripeGateway`,
`MockBlockchainDriver`, `EthereumDriver`, `MemoryMessageChannel`, `ImapChannel`, `TwilioChannel`, `SlackChannel`), and so does the test of a module package created with
`npm create @appweaver module` (`--contract storage`, `mailer` or `sms`). Run a driver of a remote service against a
test instance or an emulator, the mailer suite against a test inbox or a mocked transport, the SMS suite against a
test number or a mocked API and the AI suite against a mocked server or a local model, since they send real requests.

## Documentation

- [Modules reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/modules.md) – the module packages and the drivers of a contract
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).

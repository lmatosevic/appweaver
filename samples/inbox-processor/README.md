# Inbox Processor

> Appweaver sample - Inbox processor analysing text lines on a queue, fed by a file, an API and a mailbox

A small processing pipeline: lines of text arrive by being appended to a file in the project root, posted to the
API, or sent by email to a mailbox, each is recorded as an entry and put on a queue, and a worker analyses it (word count, normalized text, keyword
tags, a checksum), stores the results and appends them to an outbox file. Rejected lines fail at once, other errors
are retried, and an admin triggers a scan of the inbox file or a retry of a failed entry over the API.

Created with `npm create @appweaver inbox-processor -- --add queue messaging docker --port 5007`, the default `data`
and `web` with `queue`, the `redis` it requires, and `messaging` with its IMAP driver.

## What it showcases

| Feature                                                                                    | Where                                                                  |
|--------------------------------------------------------------------------------------------|------------------------------------------------------------------------|
| A local module with its config, a lifecycle service, a `main` part and a `web` part        | [`modules/inbox/module.ts`](src/modules/inbox/module.ts)               |
| A queue worker with retries (BullMQ on Redis, in memory for the tests)                     | [`modules/inbox/main.ts`](src/modules/inbox/main.ts)                   |
| Permanent and transient failures: the attempts tracked on the entry, the same on any queue | [`modules/inbox/process-entry.ts`](src/modules/inbox/process-entry.ts) |
| A file watcher started and stopped with the application, its position kept in `Memory`     | [`modules/inbox/inbox-watcher.ts`](src/modules/inbox/inbox-watcher.ts) |
| Custom routes triggering the jobs: submit, scan, retry, and the counts by status           | [`modules/inbox/routes.ts`](src/modules/inbox/routes.ts)               |
| A listener handed every email arriving in a mailbox (`onMessage`), by a job of the queue    | [`modules/inbox/mail-listener.ts`](src/modules/inbox/mail-listener.ts) |
| An idempotent handler: the entries written by the reference of their email and line         | [`modules/inbox/entries.ts`](src/modules/inbox/entries.ts)             |
| The mailbox read on demand and synced now (`MessagingService`), the memory mailbox of dev   | [`modules/inbox/mail-routes.ts`](src/modules/inbox/mail-routes.ts)     |
| An IMAP channel in the config, a `memory` one in dev and in the tests                       | [`appweaver.json`](appweaver.json)                                     |
| Public reads and admin-only writes of a resource written only by the pipeline              | [`resources/entry/routes.ts`](src/resources/entry/routes.ts)           |
| Application error codes (`LINE_REJECTED`, `ENTRY_NOT_FAILED`) mapped to 422 and 409        | [`modules/inbox/errors.ts`](src/modules/inbox/errors.ts)               |
| A JSON column of tags, and a Prisma `groupBy` for the counts                               | [`modules/inbox/entries.ts`](src/modules/inbox/entries.ts)             |
| End-to-end tests waiting for the queue, over HTTP, through the file and the mailbox        | [`test/e2e/inbox.test.ts`](test/e2e/inbox.test.ts)                     |

## Getting started

Build the monorepo once from the repository root (`npm install && npm run build`), then in this directory:

```bash
cp .env.example .env         # NODE_ENV=dev
docker compose up -d redis   # Redis on :6379, for the queue and the inbox position
npm run migrate              # create the SQLite database in data/
npm run seed                 # the roles and the admin, printing the admin password
npm run dev                  # http://localhost:5007, Swagger UI at http://localhost:5007/swagger
```

`docker compose up` runs the whole stack instead. Its worker reads `inbox/inbox.txt` and writes `inbox/outbox.txt` of
the mounted `inbox/` directory (`INBOX_FILE_PATH` and `INBOX_OUTBOX_PATH`). Without Redis, run with
`MEMORY_PROVIDER=memory QUEUE_PROVIDER=memory`, the queue and the inbox position then living in the process.

## Try it out

Every line appended to `inbox.txt` becomes an entry, and its results land in `outbox.txt`:

```bash
echo "Urgent: the invoice payment failed" >> inbox.txt
echo "! this line is rejected" >> inbox.txt
echo "? this one fails its first attempt, then succeeds" >> inbox.txt
cat outbox.txt
# #1 b0210001c6db10b0 words=5 tags=invoice,urgent urgent the invoice payment failed
# #3 5afcc3d31f1ab91f words=8 tags=- this one fails its first attempt then succeeds
```

The same through the API, which also triggers the jobs:

```bash
# Anyone submits lines and follows them. The entries of the emails and of the inbox file are for a signed-in user only
curl -s localhost:5007/api/inbox -H 'content-type: application/json' \
  -d '{"lines":["Meeting tomorrow about the crash","How do I get a refund?"]}' | jq '[.entries[] | {id, status}]'
curl -s localhost:5007/api/inbox/stats
curl -s localhost:5007/api/entries/query -H 'content-type: application/json' \
  -d '{"filter":{"status":"Processed"},"sort":"-processedAt"}' | jq '.items[] | {id, words, tags, normalized}'

# An admin reads the inbox file now, and retries a failed entry
TOKEN=$(curl -s localhost:5007/auth/login -H 'content-type: application/json' \
  -d "{\"username\":\"admin@inbox.example.com\",\"password\":\"$ADMIN_PASSWORD\"}" | jq -r .accessToken)
curl -s -X POST localhost:5007/api/inbox/scan -H "authorization: Bearer $TOKEN"
curl -s -X POST localhost:5007/api/entries/2/retry -H "authorization: Bearer $TOKEN" | jq '{status, attempts}'
```

### Emails

Every email arriving in the `mail` channel becomes entries too, its subject and each line of its text (the quoted
lines of a reply, the automatic replies and the mailing lists left out). `@appweaver/messaging` stores the email and
hands it to the listener by a job of its queue, again after a failure, so the entries are written by the reference of
their email and line, never twice.

In development the channel is a `memory` mailbox kept in the process, which an admin delivers an email to:

```bash
curl -s localhost:5007/api/inbox/mail/simulate -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"from":"jane@example.com","subject":"Urgent: the invoice is broken","text":"The payment failed twice.\nCan we have a call tomorrow?"}'
curl -s localhost:5007/api/entries/query -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"filter":{"source":"Email"},"sort":"id"}' | jq '.items[] | {reference, status, tags, text}'
# {"reference":"mail:memory-1#0","status":"Processed","tags":["bug","invoice","urgent"],"text":"Urgent: the invoice is broken"}
# {"reference":"mail:memory-1#1","status":"Processed","tags":["invoice"],"text":"The payment failed twice."}
# {"reference":"mail:memory-1#2","status":"Processed","tags":["meeting"],"text":"Can we have a call tomorrow?"}

# The mailbox read on demand, and its new emails read now instead of at the next poll
curl -s "localhost:5007/api/inbox/mail?subject=invoice" -H "authorization: Bearer $TOKEN" | jq .items
curl -s -X POST localhost:5007/api/inbox/mail/sync -H "authorization: Bearer $TOKEN"
```

A real mailbox is read over IMAP (TLS on port 993, kept open with IDLE, so an email is handled as it arrives) once
`.env` names it, the `simulate` route then gone. The channel starts at the emails arriving from now on, and marks the
ones it submitted as seen (`afterReceive` in [`appweaver.json`](appweaver.json)):

```bash
MESSAGING_CHANNELS_MAIL_DRIVER=imap
MESSAGING_CHANNELS_MAIL_HOST=imap.example.com
MESSAGING_CHANNELS_MAIL_USERNAME=me@example.com
MESSAGING_CHANNELS_MAIL_PASSWORD=...          # an app password, where the provider has them
```

## Tests

```bash
npm run test  # unit tests of the analysis and of the lines of an email
npm run e2e   # the pipeline over HTTP, through the inbox file and the memory mailbox, with the in-memory queue
```

## License

UNLICENSED

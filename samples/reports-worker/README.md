# Reports Worker

> Appweaver sample - Reports worker aggregating a ledger on a schedule, without a server

A background worker with a database and no HTTP server: it keeps a ledger of transactions, builds a report of every
day after midnight, stores it as a CSV file in an S3 bucket, archives the transactions past their retention (their
totals stay in the reports), imports bank exports from CSV files, and prints reports from the command line.

Created with `npm create @appweaver reports-worker -- --add scheduler s3 docker --exclude web --yaml`, so it has the
default `@appweaver/data`, `@appweaver/cron` and `@appweaver/s3`, but not the default `@appweaver/web`.

## What it showcases

| Feature                                                                                | Where                                                                                  |
|----------------------------------------------------------------------------------------|----------------------------------------------------------------------------------------|
| An application with a database and no server: resources without routes                 | [`resources/`](src/resources/transaction/model.ts)                                     |
| A worker kept running by its cron jobs, the scheduled report and archive jobs          | [`features/reports/report-jobs.ts`](src/features/reports/report-jobs.ts)               |
| The health listener of an app without a server (`healthCheck.port`), the Docker check  | [`appweaver.yml`](appweaver.yml), [`docker-compose.yml`](docker-compose.yml)           |
| The config file in YAML instead of JSON, with comments                                 | [`appweaver.yml`](appweaver.yml)                                                       |
| The files in an S3 bucket (`@appweaver/s3`), so any number of workers share them       | [`appweaver.yml`](appweaver.yml), [`docker-compose.yml`](docker-compose.yml)           |
| Files stored through the `Storage` contract, the same code for a bucket or the disk    | [`features/reports/report-file.ts`](src/features/reports/report-file.ts)               |
| Idempotent upserts by a unique key (one report per day), rebuilt for late transactions | [`features/reports/daily-report.ts`](src/features/reports/daily-report.ts)             |
| A JSON column holding the net amount of every category                                 | [`resources/daily-report/model.ts`](src/resources/daily-report/model.ts)               |
| One-shot tasks with arguments: a CSV import and a report printed as a table            | [`tasks/`](src/tasks/report.ts)                                                        |
| Imports deduplicated by the reference of the source system                             | [`features/import/import-transactions.ts`](src/features/import/import-transactions.ts) |
| A seeder generating a reproducible ledger, and its reports                             | [`database/seeders/`](database/seeders/001-create-transactions.ts)                     |
| Amounts stored in cents, totals calculated without floating point errors               | [`features/reports/summary.ts`](src/features/reports/summary.ts)                       |

## Getting started

Build the monorepo once from the repository root (`npm install && npm run build`), then in this directory:

```bash
cp .env.example .env    # NODE_ENV=dev, and the keys of the S3 server
docker compose up -d s3 # the S3 server holding the bucket of the report files, on http://localhost:8333
npm run migrate         # create the SQLite database in data/
npm run seed            # the last 45 days of a household ledger, and their reports
npm run dev             # the worker, its health listener on http://localhost:5006/health/check
```

`docker compose up` runs the S3 server, the migrations, the seeder and the worker in containers, the SQLite database
and the bucket in named volumes, and checks the worker's health on its listener.

## S3 storage

The worker keeps no file on its own disk: `@appweaver/s3` is the `Storage` of the application, so the report files go
to the bucket of `storage.s3` in [`appweaver.yml`](appweaver.yml), and a worker on another server reads the same
files. Nothing in the code names S3: [`report-file.ts`](src/features/reports/report-file.ts) stores a file with
`inject(Storage).store()`, and the tests run it on the local disk (`storage.provider: local` in the `test`
environment).

The `s3` service of [`docker-compose.yml`](docker-compose.yml) is [SeaweedFS](https://github.com/seaweedfs/seaweedfs),
an S3 server keeping the `reports-worker` bucket in a volume, with the keys of `.env`. It runs `weed mini`, every
component of SeaweedFS in one process, which suits a sample or one small server: a production cluster runs its
masters, volume servers and filers apart, with replication. On a single server a
[Versity Gateway](https://github.com/versity/versitygw) is the simpler choice, serving a directory of the disk as S3
and keeping every object a normal file. To use AWS S3, Cloudflare R2 or another S3 service instead, set its bucket,
endpoint and keys in `.env`, i.e. for R2:

```bash
STORAGE_S3_BUCKET=my-reports
STORAGE_S3_REGION=auto
STORAGE_S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
STORAGE_S3_FORCE_PATH_STYLE=false
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
```

## Try it out

```bash
# The reports of the last 7 days, and their totals by category
npx weaver run report

# A period of your choice, building the reports it misses
npx weaver run report 2026-10-01 2026-10-31

# Import a bank export: run it twice, the second run skips every reference it imported
npx weaver run import fixtures/transactions.csv
# The rows of a day already archived are left out, its report keeps the totals of the deleted transactions
npx weaver run report 2026-10-01 2026-10-04

# Store the reports of a period as CSV files in the bucket, as the daily job does for yesterday's report.
# It prints their names and a signed link to the last one, which downloads it from the S3 server for 15 minutes
npx weaver run report 2026-10-01 2026-10-04 --store

# The health of the running worker: the database, memory, storage (the bucket) and queue
curl -s localhost:5006/health/check | jq
```

The daily job runs at 00:05 UTC. On Node, `weaver run` runs the build output of a task, so run `npm run build` after a
change (`npm run dev` rebuilds on every change).

## Tests

```bash
npm run test  # unit tests of the totals, the dates and the CSV parsing
npm run e2e   # the reports, the import, the archive and the report task, against a temporary SQLite database
              # and the local file storage, so they need no S3 server
```

## License

UNLICENSED

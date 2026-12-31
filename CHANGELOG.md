## [3.11.1](https://github.com/lmatosevic/appweaver/compare/v3.11.0...v3.11.1) (2026-12-31)

### Bug Fixes

* add option to turn the refresh tokens off and document JWT auth without sessions ([23f32aa](https://github.com/lmatosevic/appweaver/commit/23f32aaf434dbfbc1793a4ba05453004f73bf42e))

## [3.11.0](https://github.com/lmatosevic/appweaver/compare/v3.10.0...v3.11.0) (2026-12-31)

### Features

* keep the refresh token sessions in the database without Redis ([5507bc6](https://github.com/lmatosevic/appweaver/commit/5507bc61399dbd7f8c49b6bb7293bf128266d61b))
* list and end the sessions of a user, and keep the tokens in HttpOnly cookies ([1e72eb4](https://github.com/lmatosevic/appweaver/commit/1e72eb4a7a78164bf0e7a1a66ac6a2eb8627fe7d))

## [3.10.0](https://github.com/lmatosevic/appweaver/compare/v3.9.0...v3.10.0) (2026-12-30)

### Features

* scaffold Kubernetes deployment with a Helm chart, and add graceful shutdown in containers ([8f22cc2](https://github.com/lmatosevic/appweaver/commit/8f22cc2025e8f39e3f8641593754cc9af324dcb5))

## [3.9.0](https://github.com/lmatosevic/appweaver/compare/v3.8.2...v3.9.0) (2026-12-30)

### Features

* create-appweaver creates a Bun project when run with Bun, --runtime selects the runtime ([909a64f](https://github.com/lmatosevic/appweaver/commit/909a64f47fd2d7d64f76bb0e9b44655139c870c7))
* S3 file storage with the @appweaver/s3 package ([09bfbde](https://github.com/lmatosevic/appweaver/commit/09bfbde6c6e52e74ff319bab24bea6c861b6cc9b))

### Bug Fixes

* Redis commands no longer time out when the event loop was blocked ([72da1b1](https://github.com/lmatosevic/appweaver/commit/72da1b165e40b0ba106cdd000a8ea83db0baa418))
* the server compiles one request validator for all its route contexts ([e9345a3](https://github.com/lmatosevic/appweaver/commit/e9345a34e0b6fcd9e609c7bc4241a9de64974c6b))

## [3.8.2](https://github.com/lmatosevic/appweaver/compare/v3.8.1...v3.8.2) (2026-12-29)

### Bug Fixes

* deny the install script of fsevents ([f3f9480](https://github.com/lmatosevic/appweaver/commit/f3f94803c0e984280251a7ca8f59d73611171533))
* dev server watch mode no longer restarts without a change on macOS ([fe6b297](https://github.com/lmatosevic/appweaver/commit/fe6b2971f02b12aa367ad3e48b79b4eeb2c61065))

## [3.8.1](https://github.com/lmatosevic/appweaver/compare/v3.8.0...v3.8.1) (2026-12-29)

### Bug Fixes

* override mysql2 version to prevent the SQL injection of GHSA-f763-mv98-7rv9 ([33ade41](https://github.com/lmatosevic/appweaver/commit/33ade414e0dcd029b0b5f08225ac555bfe3f9d1c))
* replace the unmaintained 3rd party dependencies with internal code ([efb1e5e](https://github.com/lmatosevic/appweaver/commit/efb1e5ecd367b8b81b92e3da554845d10bfd3ba8))
* support the config files in YAML format ([640bb2f](https://github.com/lmatosevic/appweaver/commit/640bb2fb95b6996089ccef22a0b45b60f3d2f943))

## [3.8.0](https://github.com/lmatosevic/appweaver/compare/v3.7.1...v3.8.0) (2026-12-28)

### Features

* add the system metrics of an instance over HTTP, realtime and OpenTelemetry ([076fa74](https://github.com/lmatosevic/appweaver/commit/076fa744ec92bd3df582fcd9393fa5adac535ab8))
* fail the start on an unreachable database with database.requiredOnStart ([66eef5b](https://github.com/lmatosevic/appweaver/commit/66eef5bcb939d7417294ee219c3970904271c31d))

### Bug Fixes

* accept the photos of 64 megapixels by default ([872f58e](https://github.com/lmatosevic/appweaver/commit/872f58e21c5e10bb839f9517a6b0cac5e685cbe9))
* add an idempotency key to the subscriptions so a retry never starts a second one ([fbcdff1](https://github.com/lmatosevic/appweaver/commit/fbcdff1b25bc3bb4feb0daabe00e5b3806aee08c))
* add the journal mode of SQLite and time the benchmarks with the monotonic clock ([1ddde9d](https://github.com/lmatosevic/appweaver/commit/1ddde9d64560156c11a49e483e8f1b6b237776f7))
* allow starting the app without a configured cache provider ([1e0eba0](https://github.com/lmatosevic/appweaver/commit/1e0eba0a95f6cdac12770539f98c393ff328af18))
* apply the policy of every model a write reaches, before its hooks run ([be2e101](https://github.com/lmatosevic/appweaver/commit/be2e1011f0e6d5a10c4ec4b93d1b9bb87365c7e6))
* apply the write restrictions to a record a connect-or-create moves ([258ed9f](https://github.com/lmatosevic/appweaver/commit/258ed9f1ebbd4d1d2cb59abfb0e1685a5e5556ba))
* close the realtime connections of a changed or deleted API key ([2443091](https://github.com/lmatosevic/appweaver/commit/2443091e2f150358d5c4496e4f1e60aa6e88d1ee))
* create the first admin account with an address receiving no mail instead of one of another domain ([db36aa3](https://github.com/lmatosevic/appweaver/commit/db36aa3617746d55310133898456adc806527f9a))
* deny anonymous requests in the policies of the samples and document how ([4010958](https://github.com/lmatosevic/appweaver/commit/40109586a8bf175c1fd6e3f3f5a0b9fcfe2a1c02))
* drop a blockchain transaction only once another one used its nonce ([afc8af5](https://github.com/lmatosevic/appweaver/commit/afc8af5b3d726caeee9f1dfeb59bc9e3541141dd))
* exit weaver start with the exit code of the application ([b968b4a](https://github.com/lmatosevic/appweaver/commit/b968b4a47d15e48c23b19db27d9786839292e48c))
* finish the running jobs before the database closes, and bound the time of a shutdown ([52e21a4](https://github.com/lmatosevic/appweaver/commit/52e21a48363eafd08b1281fcda1f286494bab4bf))
* hide the entries of the emails and of the inbox file from anonymous readers in the inbox-processor sample ([0bbe71c](https://github.com/lmatosevic/appweaver/commit/0bbe71c1bbc43e613836fd50e8fc655e99597974))
* keep a buffer attached to an email on every queue ([d5e4cda](https://github.com/lmatosevic/appweaver/commit/d5e4cda7af04598c67beb5b555eaaad6cdd8dca9))
* keep serving public routes past the sign-in limit and count per-user limits after the authentication ([88e1ce9](https://github.com/lmatosevic/appweaver/commit/88e1ce93011c8a74514074248101601fbe9040d8))
* keep the environment variables holding a dollar sign as they are ([52c9bce](https://github.com/lmatosevic/appweaver/commit/52c9bce0f7ad7aa839c4dda8ce7a914dbd2e5207))
* keep the report of an archived day in the reports-worker sample ([1bde4ef](https://github.com/lmatosevic/appweaver/commit/1bde4ef5a7ec86a3f8de7d28458e1cd94855b4ed))
* keep the scope of an API key on a realtime connection and stop serving closed and unread ones ([1fd879f](https://github.com/lmatosevic/appweaver/commit/1fd879f47a65bbf38254419dddc17950d9147983))
* keep the server running after a rejected file upload ([6d0dae3](https://github.com/lmatosevic/appweaver/commit/6d0dae32a93236e87b2ee9f9d359f52b84843f6b))
* know the user of a public route and rate limit the requests the authentication refuses ([a6bb42d](https://github.com/lmatosevic/appweaver/commit/a6bb42d5b32cd445c22061cd70828e50ef8c7389))
* let nobody grant or take over more permissions than they hold in the hr sample, and decide a leave once ([b8b12e1](https://github.com/lmatosevic/appweaver/commit/b8b12e14834fa5244ec2405393cad5e6a095c610))
* limit the tokens of an MCP client to the MCP endpoint ([933ea3a](https://github.com/lmatosevic/appweaver/commit/933ea3a452605e215083b8dc813ee1f6a798c24f))
* match a relation hidden from the output by its id only in the filters and sorts of a request ([12421ee](https://github.com/lmatosevic/appweaver/commit/12421eebe5ceb793cbc994724d4ee08581c90e65))
* match the pattern of a message filter in linear time ([38c53ee](https://github.com/lmatosevic/appweaver/commit/38c53ee5cb3fa19ad70049a11c0974a625190015))
* moderate the comments of the cms sample as an admin, and never rename a shared tag through a post ([9532868](https://github.com/lmatosevic/appweaver/commit/953286803a65e8ae9ea3b159e5921dd3d06e7776))
* never store or audit the secret of a new API key ([8e7809d](https://github.com/lmatosevic/appweaver/commit/8e7809d4b119dad692940f069fe335aad515172a))
* open the realtime connection again when it is given up while it opens ([c221638](https://github.com/lmatosevic/appweaver/commit/c2216388e70df185849fb20bbdae885ac502828e))
* process the jobs of the in-memory queue up to the concurrency of its workers ([5eba87c](https://github.com/lmatosevic/appweaver/commit/5eba87c7acf8c9ea4dc100a4708b008510bcc2c4))
* read the nonce of a missing blockchain transaction within the state a node keeps ([7107268](https://github.com/lmatosevic/appweaver/commit/7107268b8998312cc1c46446d113573255af088a))
* refuse to reset a database that is not a test one in weaver test setup and reset ([514053c](https://github.com/lmatosevic/appweaver/commit/514053c11f5f2a477e46c322ac438c6edee84ce2))
* reject an uploaded image of too many pixels before it is decoded ([2708d03](https://github.com/lmatosevic/appweaver/commit/2708d033ed37b50372c52802c232494791602c51))
* reject the pings of an unlikely time in the vehicle-tracking sample ([bfafa02](https://github.com/lmatosevic/appweaver/commit/bfafa02abc330c1b2dd10e50aa76bf1ed58a1b8c))
* remove the API keys and the 2FA of an account once the owner of its unverified address claims it ([778d24f](https://github.com/lmatosevic/appweaver/commit/778d24febd1dca75e960ccb8438cba43bfbad269))
* run no AI tool twice on a failover, and wait longer for the queued calls ([54c61bc](https://github.com/lmatosevic/appweaver/commit/54c61bc54d414ae5b05977f4a376422646306b7f))
* run the seeders and the SQL migrations outside of the transaction holding their lock ([1396a4d](https://github.com/lmatosevic/appweaver/commit/1396a4da1dc37e238d3647a9df35355052d3d7cb))
* send a payment again and keep a subscription whose gateway never answered ([34aa518](https://github.com/lmatosevic/appweaver/commit/34aa518a2cc7fe247ed0c581e86034b991f3d037))
* serve the public routes of an application without a database ([62a3152](https://github.com/lmatosevic/appweaver/commit/62a31528eefecf85755fad485a4c05ebc6d92b43))
* stop the application within 10 seconds by default, the time Docker waits before it kills it ([70c019c](https://github.com/lmatosevic/appweaver/commit/70c019c6fb6f3a5a2e70dff5ec0a8349da0f8d52))
* write the last audit entries while the application stops with a queue ([1eb70e8](https://github.com/lmatosevic/appweaver/commit/1eb70e8aae1d9602e650febecaf72fef232365ef))

## [3.7.1](https://github.com/lmatosevic/appweaver/compare/v3.7.0...v3.7.1) (2026-12-26)

### Bug Fixes

* answer 404 on the webhook of a messaging channel taking none ([14abb71](https://github.com/lmatosevic/appweaver/commit/14abb7109563ddc365ddc8bcafc4de74613834c9))
* hide the secrets of the options of a channel in weaver config print ([5b15d16](https://github.com/lmatosevic/appweaver/commit/5b15d16742affb1c0317e7c7ecaa04cc6a3ffe12))
* keep a Twilio poll cursor of any length ([6eb12f2](https://github.com/lmatosevic/appweaver/commit/6eb12f27f420451b018f291b752a0a429123395f))
* keep moved emails readable and read only the unseen backlog on IMAP ([27c179b](https://github.com/lmatosevic/appweaver/commit/27c179b455b1eb3beb86753aa5075601e325c94b))
* read the options of a messaging channel from the config ([eb9ad6c](https://github.com/lmatosevic/appweaver/commit/eb9ad6ca1c0db25617e22a67c4af84500538c818))
* stop the application although a mail server went silent ([03e5d7a](https://github.com/lmatosevic/appweaver/commit/03e5d7ab02a79644689c9163277f857fe6a1a6e7))
* stop the application when its start fails ([f2bda6d](https://github.com/lmatosevic/appweaver/commit/f2bda6d4c70e9c5a658728a653272f84181f429d))

## [3.7.0](https://github.com/lmatosevic/appweaver/compare/v3.6.0...v3.7.0) (2026-12-26)

### Features

* receive emails and messages with new messaging package ([e171539](https://github.com/lmatosevic/appweaver/commit/e1715396982a8eff31d22235fe2fd917c86b1ca6))
* send messages on any channel through one interface ([db2bc2a](https://github.com/lmatosevic/appweaver/commit/db2bc2ab7d38f358e5cec43f13fbc74945765065))

### Bug Fixes

* store a received message once when a webhook and a read take it at once ([17f396e](https://github.com/lmatosevic/appweaver/commit/17f396eddd19e7a1803f06ff0a6f184d7c045963))

## [3.6.0](https://github.com/lmatosevic/appweaver/compare/v3.5.0...v3.6.0) (2026-12-22)

### Features

* generate the client types without openapi-typescript ([0527ffe](https://github.com/lmatosevic/appweaver/commit/0527ffe4eb4f20cc37b74fe1fdbaa7283352f328))
* send the client requests without openapi-fetch ([cc85303](https://github.com/lmatosevic/appweaver/commit/cc85303f590f139a48a706dc7d86b40954171601))
* upgrade to TypeScript 6 ([cf12eb4](https://github.com/lmatosevic/appweaver/commit/cf12eb47f4e98f25b96b5da6a7a1939274036b67))

### Bug Fixes

* remove unused tsconfig baseUrl ([8434397](https://github.com/lmatosevic/appweaver/commit/8434397b1bd4c6f394fa70705c1a1f7c05b3ded3))

## [3.5.0](https://github.com/lmatosevic/appweaver/compare/v3.4.1...v3.5.0) (2026-12-21)

### Features

* use a database another application manages ([138bd8c](https://github.com/lmatosevic/appweaver/commit/138bd8cff3c4ec812d9f99de2d3483ecc0b597a6))

### Bug Fixes

* **bullmq:** move the queue driver to BullMQ 6 ([0f7efb5](https://github.com/lmatosevic/appweaver/commit/0f7efb571d910b57086abe321b39023654344447))
* **docs:** standardize the documentation for each package ([608890f](https://github.com/lmatosevic/appweaver/commit/608890f2161b4d65311298aeb3e8a24967a099da))
* **ffmpeg:** settle a stopped run once its process ended, so its temporary files are removed on Windows ([49e42fe](https://github.com/lmatosevic/appweaver/commit/49e42fe1e6ae83f51e67a7785c41f226e7a0950b))

## [3.4.1](https://github.com/lmatosevic/appweaver/compare/v3.4.0...v3.4.1) (2026-12-19)

### Bug Fixes

* **ffmpeg:** check the binaries only in the instances transcoding ([1b05d7a](https://github.com/lmatosevic/appweaver/commit/1b05d7ac288fccc77ed0d4c1d4f39729f5def63f))

## [3.4.0](https://github.com/lmatosevic/appweaver/compare/v3.3.1...v3.4.0) (2026-12-19)

### Features

* add optional row-level multitenancy ([69e52cc](https://github.com/lmatosevic/appweaver/commit/69e52ccf090b4644ef4f41af640197f162e1ca9f))
* **client:** add the React bindings of the client for TanStack Query ([c7db377](https://github.com/lmatosevic/appweaver/commit/c7db37735dd4e66705eb4c93da7f53fcafc3b6e3))
* **data:** dismiss what depended on a changed email or phone of a user ([ecc8ffd](https://github.com/lmatosevic/appweaver/commit/ecc8ffd028c39ca4c4e11deff756b8a037ef639b))
* expect seeders to change, lock their runs and add the fresh deployment check ([0b1a846](https://github.com/lmatosevic/appweaver/commit/0b1a84661729d977cdca9c16b4017cdddffdf64d))
* hosted authentication pages shared by the application and the MCP sign-in ([4db0774](https://github.com/lmatosevic/appweaver/commit/4db0774ddc923d4c7952558e488003dd3ab2f28f))
* transcode the uploaded audio and videos, in the background, keeping the originals ([3ab13fe](https://github.com/lmatosevic/appweaver/commit/3ab13fe293b7c4681b2f08a961bd4d2e257473e7))

## [3.3.1](https://github.com/lmatosevic/appweaver/compare/v3.3.0...v3.3.1) (2026-12-13)

### Bug Fixes

* **cli:** upgrade to a later major version without --force and add typebox in place of @sinclair/typebox ([ce4b10e](https://github.com/lmatosevic/appweaver/commit/ce4b10e5a5a825a18b9bef7f6d8f1da6055657ec))

## [3.3.0](https://github.com/lmatosevic/appweaver/compare/v3.2.0...v3.3.0) (2026-12-13)

### Features

* critical and high priority fixes of all packages ([4dda15c](https://github.com/lmatosevic/appweaver/commit/4dda15c1be5a057b7a41b5bd749162c153500a2b))
* **payments:** hold a payment whose gateway amount or currency differs from the record ([49bae14](https://github.com/lmatosevic/appweaver/commit/49bae140cb965ea2c0afad8fd075396472efd86d))
* **payments:** refund, cancel or accept a payment held for an amount mismatch ([2dd206f](https://github.com/lmatosevic/appweaver/commit/2dd206fe385b37c4ff1739d864bfbbc3acc0cb99))
* **web:** trust no proxy by default, take a list of proxy addresses and CIDR ranges or a number of hops in SERVER_TRUST_PROXY ([85ba9ab](https://github.com/lmatosevic/appweaver/commit/85ba9ab7e5d60be06ade6723f21375202c031364))

### Bug Fixes

* **ai:** mark the headers of an AI endpoint secret ([7a51624](https://github.com/lmatosevic/appweaver/commit/7a516248e94d629d3015eff525ab24390b2494cb))
* **ai:** release the upstream request of a stream stopped early and validate the model output strictly ([a1a98d7](https://github.com/lmatosevic/appweaver/commit/a1a98d7d51d0a7bc788595efac7f573dba17dab2))
* **blockchain:** confirm the transactions on PostgreSQL, split refused log ranges and drop reorged logs ([460cc84](https://github.com/lmatosevic/appweaver/commit/460cc8434214c0bb091a9c4a3fc55e8a255d2fe7))
* **bullmq:** finish every step of a failed close and open a new queue after it ([1e37b99](https://github.com/lmatosevic/appweaver/commit/1e37b9968b5745e669039ba2707624c9cec1b519))
* **bullmq:** keep the delays and backoffs precise and answer QUEUE_CLOSED after a close ([287877d](https://github.com/lmatosevic/appweaver/commit/287877d7d4a41897dc853fcf0bb2ff3d5125e5bf))
* **cli:** refuse to generate or migrate a schema missing a model and mask credential headers ([9ad8437](https://github.com/lmatosevic/appweaver/commit/9ad8437065b176e363bfbc5d6eddb98efc96eeea))
* **common:** redact secrets in log bindings and nested records, add the onTerminate lifecycle hook ([6c9ce2c](https://github.com/lmatosevic/appweaver/commit/6c9ce2cfdd33cf80a6145f9fa6074671682f831f))
* **core:** detect duplicate definitions of falsy values ([b27bc55](https://github.com/lmatosevic/appweaver/commit/b27bc55b14eafa5d5210c3ee73485009ef1e330c))
* **core:** fix the lifecycle, cache, storage, events, health and memory edge cases ([5375e02](https://github.com/lmatosevic/appweaver/commit/5375e0225d0a9fcbca3baf97f6429c8df958c5ec))
* **core:** run onTerminate after the drivers, keep the maintenance window within the cron interval, fix in-memory and app file loading edge cases ([7c74d65](https://github.com/lmatosevic/appweaver/commit/7c74d653b3ae55b3876d628da571a102cdb6c893))
* **create:** override the vulnerable effect of Prisma in scaffolded projects, load the models before wiping the test data ([60809e7](https://github.com/lmatosevic/appweaver/commit/60809e73ea393e2f7e148feeadbf449047c2f8a6))
* **create:** refuse non-empty directories without --force and validate the project names ([5faad63](https://github.com/lmatosevic/appweaver/commit/5faad63963a54049b80cc4b7fc93eff5216fe9a7))
* **cron:** report invalid schedules as configuration errors and wait for running one-off jobs on stop ([d06ea2a](https://github.com/lmatosevic/appweaver/commit/d06ea2a7a13b03df9ad8282da0e28bcdcaac0560))
* **data:** apply the create policies of the related models to inline creates ([87e7373](https://github.com/lmatosevic/appweaver/commit/87e7373cb7ca289e54301d70b9b2a68dffee69c6))
* **data:** check the related policies of inline updates, disconnects and orphan deletes, and of the state before an update ([565cff7](https://github.com/lmatosevic/appweaver/commit/565cff745bab698c54d4bb50a64807d3e8d31601))
* **data:** count the geometry of a spatial filter as a value in the filter complexity limits ([44fbf32](https://github.com/lmatosevic/appweaver/commit/44fbf32a5c39f01e8f6a2068257c56144d7ab1a0))
* **data:** create the SQL Server full-text index and match words of different fields ([9f4375c](https://github.com/lmatosevic/appweaver/commit/9f4375c0785b9e0ab4f9f731d090fc112c316b57))
* **data:** enforce the related policies, pick and omit on relation writes and file routes ([e1d321a](https://github.com/lmatosevic/appweaver/commit/e1d321ac7908bfc47018c4636fd2f7b3ad075559))
* **handlebars:** escape the json helper output so user data cannot close a script tag ([68801c8](https://github.com/lmatosevic/appweaver/commit/68801c8e34a7804068208f1d1b4ad2ec4f483ac6))
* **mcp:** refuse excluded fields in the create and update tools and default aggregates to a visible date field ([ef638e5](https://github.com/lmatosevic/appweaver/commit/ef638e5d521288eb20bf5f6b8d7e2ea8f52f5188))
* **mcp:** refuse undeclared tool arguments and abort the tool signal only when the client leaves ([2b7d0c1](https://github.com/lmatosevic/appweaver/commit/2b7d0c18aa1c07c4f98aa26f57bce95254520c86))
* **nodemailer:** send without logging in when no user is set and never read contents from files or URLs ([b19a391](https://github.com/lmatosevic/appweaver/commit/b19a391adb13e6434eef8d4ed2de30fae1a72b2e))
* **opentelemetry:** flush the telemetry in onTerminate, after the drivers stopped ([422579a](https://github.com/lmatosevic/appweaver/commit/422579a226bb7da28c16b21e87ea1e8b89a838e8))
* **opentelemetry:** redact the secrets of the exported log records at any depth ([518a6b1](https://github.com/lmatosevic/appweaver/commit/518a6b160e7d4c23cb22103ae6fdcd9253bd6180))
* **payments:** count the minor units by ISO 4217 and guard the refunds, idempotency keys and concurrent events ([dd7d021](https://github.com/lmatosevic/appweaver/commit/dd7d02184015bb3ebd408cd2d0799815693b7c95))
* **realtime:** match filters on the record of the subscriber, send the previous state only when it was readable, apply user changes locally when their publish fails ([8727f78](https://github.com/lmatosevic/appweaver/commit/8727f78fc3913af3e112d53d4bb514ad61ca41eb))
* **realtime:** match subscription filters on visible fields, release late subscriptions and revoke without an auth model ([633c6b3](https://github.com/lmatosevic/appweaver/commit/633c6b36d7dd27606ee03746084c8047654867c8))
* **realtime:** send the state before an update only to a user who may read it ([76680e4](https://github.com/lmatosevic/appweaver/commit/76680e402cd8473beaccb7cc1c8eb731a89d64fa))
* **redis:** fix the pub/sub subscription races, connection URLs and large deletes ([b1c0d6c](https://github.com/lmatosevic/appweaver/commit/b1c0d6cb15085920d4e0b852fe468f582d09a8c3))
* **redis:** read raw special characters of a password again and refuse an unreadable URL instead of connecting to localhost ([9b027d4](https://github.com/lmatosevic/appweaver/commit/9b027d43b876c3c8e0191e35f5ccf617f2f4b36e))
* **samples:** restrict the cms users to admins and keep the webshop assistant stream open ([1e02dad](https://github.com/lmatosevic/appweaver/commit/1e02dadffac867304a9159b94b1e1153c8144d1b))
* **sharp:** end the image stream of a failed upload and write the format of the MIME type ([f030dd1](https://github.com/lmatosevic/appweaver/commit/f030dd1eb6de1197cfc96ecc9e45cf02d07b9d11))
* **stripe:** convert the minor units of ISK, UGX and MGA and turn Adaptive Pricing off ([b4fc1ef](https://github.com/lmatosevic/appweaver/commit/b4fc1efd6a773a06df1e1443cb1545348f19ac5a))
* **stripe:** ignore the events of connected accounts ([4b64adb](https://github.com/lmatosevic/appweaver/commit/4b64adbbba3cbfe91d330a042d1e2f32803edf2a))
* **testing:** run the contract suites under Bun and refuse runTestsAsAnonymous without test globals ([ffc91c5](https://github.com/lmatosevic/appweaver/commit/ffc91c577c6278e87929a160dfe578f8385ca6ae))
* **tooling:** parse the standard decorators in the Jest preset ([795bf1c](https://github.com/lmatosevic/appweaver/commit/795bf1c5cf2b6e4f5fdff8c41fc8cee594d4280a))
* **twilio:** count an accepted message as sent, mask the phone numbers of the errors and default the sender ([670c286](https://github.com/lmatosevic/appweaver/commit/670c2865d223de1845ebf6eb85778eeb79b31d44))
* **web:** fail with a configuration error when the database has no auth model ([46d5bb2](https://github.com/lmatosevic/appweaver/commit/46d5bb2e4e57aa93e8677e0534beaf523abf62fd))
* **web:** harden the account, OAuth2, Basic and API key authentication ([cb42f97](https://github.com/lmatosevic/appweaver/commit/cb42f9705e37f7f369d560e5677b14a49e8a7c2f))

## [3.2.0](https://github.com/lmatosevic/appweaver/compare/v3.1.0...v3.2.0) (2026-12-12)

### Features

* add the blockchain module and its Ethereum driver ([4628459](https://github.com/lmatosevic/appweaver/commit/4628459ff975f352f0d39e95f10c21454490a296))
* **client:** type every route in the generated paths and add raw views to every module client ([9c77c7d](https://github.com/lmatosevic/appweaver/commit/9c77c7d567d129bc2da04baabdf5ff5953bdfa88))
* correlate the clients with the traces of their requests ([6198509](https://github.com/lmatosevic/appweaver/commit/6198509ecea3220c475bf3ec725b33bb9797bea9))

### Bug Fixes

* **blockchain:** after the app restart the listener now reads the new mock chain from the start ([af2d651](https://github.com/lmatosevic/appweaver/commit/af2d651803f08ad3007f194b548ed1ec2d8d85fd))
* **cli:** declare the timescaledb extension in the Prisma schema of a PostGIS project ([823a2f2](https://github.com/lmatosevic/appweaver/commit/823a2f26275ad0ccf5b005a7ecb308eae1f00cb6))
* read the text and XML responses of the client as text ([66ecb8c](https://github.com/lmatosevic/appweaver/commit/66ecb8cb423cb08f0f715d957c96a01345b024ac))

## [3.1.0](https://github.com/lmatosevic/appweaver/compare/v3.0.0...v3.1.0) (2026-12-06)

### Features

* add raw resource operations to the client and reject error-only routes in sendRequest ([575c5a1](https://github.com/lmatosevic/appweaver/commit/575c5a10ad1f69b9b64962b0fb9b02ebb9ee7d43))
* add the payments module with the Stripe gateway support ([9f63605](https://github.com/lmatosevic/appweaver/commit/9f6360599b321c8f0cdc59894e614b5b56826761))
* write the generated client and its types into one file by default ([1ddfff6](https://github.com/lmatosevic/appweaver/commit/1ddfff67aef213d41c31aada0d08457f7fc66e71))

### Bug Fixes

* describe the auth/me route as returning the authenticated identity ([788f4f9](https://github.com/lmatosevic/appweaver/commit/788f4f9ef2331f5f294634d55752190393b5166c))
* skip the SQL migrations of a reset without Prisma migrations and roll back a failed generated columns migration ([a51ff0b](https://github.com/lmatosevic/appweaver/commit/a51ff0b39a4ce3dc2fd6ec1296abd1b6d2008bde))

## [3.0.0](https://github.com/lmatosevic/appweaver/compare/v2.10.1...v3.0.0) (2026-12-05)

### ⚠ BREAKING CHANGES

* circular values are no longer stored, and Redis entries written by 2.x must be deleted on upgrade.
* file and time series routes need the files/series actions; 2.x refresh tokens answer 401 and useRefreshToken becomes refreshTokens; Facebook emails are unverified; parseDuration and textToBytes are removed and a bare number in seriesOptions, versions.maxAge and a series bucket is milliseconds.
* a request times out after server.requestTimeout (60s, transfers server.transferTimeout) with 503 REQUEST_TIMEOUT; projectReadRecord and hideDeletedRelations are removed.
* an upload whose content contradicts its declared type is rejected with FILE_UNSUPPORTED_TYPE; weaver-client writes its types to client.types.ts without doc comments unless --comments, and paths holds only the custom routes.
* the application's own calls outside a request skip the policies; included relations are read through their model's policy; the cache* route options become one scoped cache option; a duplicate model, service, policy or routes fails (use extend*); forced 2FA enrols users without a verified channel.
* totalCount defaults to false and offsets stop at resource.maxOffset; the keepDatabaseTable keys become database.keepTables; duration and size keys take units; createRoutes registers only its listed actions (no bulk flags); shorter token lifetimes with single-use refresh tokens; aggregate takes a range and interval; abbreviated names renamed (2FA → twoFactor, geo → spatial).
* TypeBox 1.x replaces 0.x; projects lint, format and test with @appweaver/tooling and compile with noImplicitAny, without the decorator flags; uuidv5 is removed.
* an OAuth2 account links to a user without a password only by a provider-verified email; a custom provider's extractUserInfo must return emailVerified.

### Features

* add weaver doctor, weaver resource new and --json reports, slim AGENTS.md and SKILL.md, generate the configuration reference and complete the migration guide ([ecd17e0](https://github.com/lmatosevic/appweaver/commit/ecd17e0eef566b98621758c62eec804ee23cfbd8))
* bound queue job waits, sniff upload types, resolve OAuth2 avatar hosts, MCP 2026-07-28 and a smaller generated client ([d94f3b7](https://github.com/lmatosevic/appweaver/commit/d94f3b73ce760d8ca78a043c4dbfc92f667c0078))
* model views, response compression, extend* models, scoped route cache, atomic increments, SQL migrations, If-Match, index options and forced 2FA enrolment ([567ab53](https://github.com/lmatosevic/appweaver/commit/567ab539e208f266cd6bac4d9804367e88c280d4))
* move to TypeBox 1.x, add @appweaver/tooling and @appweaver/skill, use tsx and node:crypto tokens ([e5ade78](https://github.com/lmatosevic/appweaver/commit/e5ade78aebc128261e62a42cc5a784668f8f79a3))
* one-pass record projection, ordered bounded counts, compressed cache entries, request timeouts and full-text search ([d03cd63](https://github.com/lmatosevic/appweaver/commit/d03cd630c731fe00099302404bb83bebd6306bff))
* opt-in counts, duration and size units, model actions, cluster maintenance jobs, secure defaults and full names ([4e43ffd](https://github.com/lmatosevic/appweaver/commit/4e43ffd4ce1158367caf6344ac3ffaef59213ea2))

### Bug Fixes

* apply the policy of a related view to the relations reading through it ([ac793db](https://github.com/lmatosevic/appweaver/commit/ac793db5d614d64b482a0a3ca9fe9f0de238a21d))
* close view and cache leaks, rotate refresh tokens per session, unlink pre-takeover OAuth2 accounts, fix migrations, maintenance and aggregates ([f7331b2](https://github.com/lmatosevic/appweaver/commit/f7331b21bf5a212d1df76a6b71380b801cb63438))
* fix path handling in projectPath function ([1c91428](https://github.com/lmatosevic/appweaver/commit/1c914289458a15bab183a2c63f240febed82d76f))
* harden OAuth2 linking, uploads and avatars, fix the queue shutdown and idle loop and _ilike ([13480ff](https://github.com/lmatosevic/appweaver/commit/13480fff228cc6dfee618308f7127c93748649bc))
* rename swagger group Auth to Authentication ([0c8e82b](https://github.com/lmatosevic/appweaver/commit/0c8e82bacea3b87962676567225afd8561e4d803))
* store memory values as plain JSON, drop flatted and move the samples onto @appweaver/tooling ([162dd07](https://github.com/lmatosevic/appweaver/commit/162dd07cde89fa81f224e37d1abc370b6996b768))

## [2.10.1](https://github.com/lmatosevic/appweaver/compare/v2.10.0...v2.10.1) (2026-11-28)

### Bug Fixes

* bound the query filters and fix the security issues found by the load tests ([bed401b](https://github.com/lmatosevic/appweaver/commit/bed401b7f390e9597129dbb01940b7ddc4aef8b2))
* security updates ([1af4c5a](https://github.com/lmatosevic/appweaver/commit/1af4c5a27a10605b4b019617500ef16a63d2dd20))

## [2.10.0](https://github.com/lmatosevic/appweaver/compare/v2.9.0...v2.10.0) (2026-11-21)

### Features

* add support for storage file versioning ([178a23b](https://github.com/lmatosevic/appweaver/commit/178a23b9b48c00f79102dcee98efc4d1f58efab7))
* add the audit log of the requests and the record changes ([dce8d2f](https://github.com/lmatosevic/appweaver/commit/dce8d2f11374281ba277bb7354172c35a89b7b90))

### Bug Fixes

* add missing audit userId on auth routes ([8a17e3f](https://github.com/lmatosevic/appweaver/commit/8a17e3fbf1711ae43c9c0eb5a297327b9a3a705f))

## [2.9.0](https://github.com/lmatosevic/appweaver/compare/v2.8.0...v2.9.0) (2026-11-20)

### Features

* **mcp:** ask for the password and the 2FA code in the OAuth sign-in flow ([08763af](https://github.com/lmatosevic/appweaver/commit/08763af02fe3db0e63718513b96891f2fd20a090))
* **mcp:** cache the read-only tool results and limit the tool calls per user ([c1682c3](https://github.com/lmatosevic/appweaver/commit/c1682c34292ff53e9085dea2511c8d53975dd1d4))
* **mcp:** let the MCP clients sign their users in with OAuth ([556ac5c](https://github.com/lmatosevic/appweaver/commit/556ac5cfc7d01e7694ff73e6cc80cd334b989fc2))
* **mcp:** sign the MCP users in with their email and password, and opt in to the bot checks of the auth routes ([628111f](https://github.com/lmatosevic/appweaver/commit/628111f5e10505fbf679e1becd3aba865762d5d0))

### Bug Fixes

* add omit config for relational output models ([afd2f8a](https://github.com/lmatosevic/appweaver/commit/afd2f8ab00d4a2af1ab5b799ccf51213b0744ac4))
* fix mcp schema serialization ([89e9cc1](https://github.com/lmatosevic/appweaver/commit/89e9cc113757375b7a0b9883d1a3db5d8092b419))
* fix relation ID mapping bug ([39616c4](https://github.com/lmatosevic/appweaver/commit/39616c47b40f61d1edc90d7dea4fe54924a9b665))
* remove special characters from generated API key ([f1b713d](https://github.com/lmatosevic/appweaver/commit/f1b713d3f8ff716a8ca86b2590cc0d93bdcfeb19))
* rename phoneNumber to phone in auth model resource ([1f7fd27](https://github.com/lmatosevic/appweaver/commit/1f7fd2767a609f36b8974ff1487dd797243484e2))
* show first and las 4 characters for generated API keys ([3249456](https://github.com/lmatosevic/appweaver/commit/32494562ad351ec521ad03d2935b2fc2fd3627cc))

## [2.8.0](https://github.com/lmatosevic/appweaver/compare/v2.7.1...v2.8.0) (2026-11-19)

### Features

* **ai:** add the AI module and the OpenAI-compatible driver ([ec1f9bc](https://github.com/lmatosevic/appweaver/commit/ec1f9bc745dbd3a1bfdc5e722ef93359b4e3bd96))
* **mcp:** add the MCP server of the AI agents ([0164ded](https://github.com/lmatosevic/appweaver/commit/0164ded618278fa390af36dc95d9c70cc912b6c4))

## [2.7.1](https://github.com/lmatosevic/appweaver/compare/v2.7.0...v2.7.1) (2026-11-18)

### Bug Fixes

* **realtime:** input error handling and validation ([5f51a2d](https://github.com/lmatosevic/appweaver/commit/5f51a2dc661ab90f848210884659b5ce8afae911))

## [2.7.0](https://github.com/lmatosevic/appweaver/compare/v2.6.1...v2.7.0) (2026-11-18)

### Features

* client input streams, access control, and rolling-update draining ([8f5fdfc](https://github.com/lmatosevic/appweaver/commit/8f5fdfce9e6476af349866c64b76726dd0f9799c))
* streams of chunks to one or many connections ([9eb6f37](https://github.com/lmatosevic/appweaver/commit/9eb6f37908eb7d8b1866e41c97e4495b9c567fb3))

### Bug Fixes

* enable unit tests to run in parallel ([deb65e3](https://github.com/lmatosevic/appweaver/commit/deb65e3188e380002ae6212d158a0bc3e434fd87))
* security updates ([5a37f2a](https://github.com/lmatosevic/appweaver/commit/5a37f2a98edf793e6660ee25850e28303b62cf88))

## [2.6.1](https://github.com/lmatosevic/appweaver/compare/v2.6.0...v2.6.1) (2026-11-17)

### Bug Fixes

* register the TypeBox string formats before validating realtime payloads ([c34db11](https://github.com/lmatosevic/appweaver/commit/c34db111be964fbf49dbf3adf0b9c7beea1adb54))

## [2.6.0](https://github.com/lmatosevic/appweaver/compare/v2.5.0...v2.6.0) (2026-11-17)

### Features

* add geo fields and spatial queries ([6800299](https://github.com/lmatosevic/appweaver/commit/68002998eb4e2d4ac6eead10aea1c97c2188a1b1))
* add OpenTelemetry support for traces, metrics and logs ([a6bd1a9](https://github.com/lmatosevic/appweaver/commit/a6bd1a93d87cca742c67b7f9638660c0b5237f3a))
* add the realtime module with WebSocket and SSE subscriptions ([7f5b280](https://github.com/lmatosevic/appweaver/commit/7f5b280e1e82b7724af2154f1d3a7afbb10df3b1))
* migration check, migrate and seed dry runs, and SMS driver template ([7639730](https://github.com/lmatosevic/appweaver/commit/7639730fdd87fed69f8473124fd6dd25ca77d426))
* run the migrations with a separate database URL ([f0cbb0c](https://github.com/lmatosevic/appweaver/commit/f0cbb0c2f24d34c85c17232324c00d0a3d837575))

### Bug Fixes

* compare the SQLite paths of the migration URL with forward slashes ([09563ba](https://github.com/lmatosevic/appweaver/commit/09563ba80514ca1dc95e84f246bd1eaa7915ad63))
* ensure timescaledb extension is created under a lock ([70e57b3](https://github.com/lmatosevic/appweaver/commit/70e57b3af5ac8c4b3db231f915f9a2e87bb306d2))
* run the e2e test files one at a time ([bd09f52](https://github.com/lmatosevic/appweaver/commit/bd09f52224fed6549bbaa5b6903fff78ed7dc849))
* update nodemailer version to mitigate CVE ([b98d3e8](https://github.com/lmatosevic/appweaver/commit/b98d3e87ad9829582ec4734f453d08a5c2436c8a))

## [2.5.0](https://github.com/lmatosevic/appweaver/compare/v2.4.1...v2.5.0) (2026-11-08)

### Features

* implement createTask factory function for creating and running application one-shot tasks ([595b65b](https://github.com/lmatosevic/appweaver/commit/595b65b1acddb43562b74fbc254e274f10b7f7cb))
* multi-method 2FA with SMS (Twilio), authenticator apps (TOTP) and recovery codes ([df8f36e](https://github.com/lmatosevic/appweaver/commit/df8f36ef77b5b113309a6b700ace0d1731b28d0b))
* time series fields of the resource models ([d8c391f](https://github.com/lmatosevic/appweaver/commit/d8c391ff9da0fc4c3dfd967af410566bdd23100b))

### Bug Fixes

* conditionally show account, 2fa and verification routes if underlying module is enabled ([c55674a](https://github.com/lmatosevic/appweaver/commit/c55674a7313c72fae4741db96f92a7fb930b0c5b))
* fix SQL Server schema generation for enums and relations ([d9571ae](https://github.com/lmatosevic/appweaver/commit/d9571ae3000ba8953717971202a04eda9a022f04))
* fix time-series ingestion bugs ([8f0fe7d](https://github.com/lmatosevic/appweaver/commit/8f0fe7db68efc87bcfb547bf20704f747b587760))
* make optional phone number when sending verify SMS message ([c41537d](https://github.com/lmatosevic/appweaver/commit/c41537db281761bc7c3c344689cd71aa8b8e9b5f))
* normalize 2FA enums to PascalCase standard ([1509d7b](https://github.com/lmatosevic/appweaver/commit/1509d7b8a485c38a23f107f4031877a60c26414c))
* optimize templates module import ([47c649e](https://github.com/lmatosevic/appweaver/commit/47c649e5c1c16458f4dd2be6e093a564fd448c9a))
* security package updates ([ef3a5a0](https://github.com/lmatosevic/appweaver/commit/ef3a5a05e91889366ada3b2aeac052b37560a8e5))

## [2.4.1](https://github.com/lmatosevic/appweaver/compare/v2.4.0...v2.4.1) (2026-11-01)

### Bug Fixes

* client no longer sends id in body of update request ([7d0ce1d](https://github.com/lmatosevic/appweaver/commit/7d0ce1d605b81359d722df022fb77195402463dc))

## [2.4.0](https://github.com/lmatosevic/appweaver/compare/v2.3.0...v2.4.0) (2026-11-01)

### Features

* standardized CLI commands to POSIX/GNU style ([2393bc7](https://github.com/lmatosevic/appweaver/commit/2393bc7a958a6c7b9f99977a730f574853e71db2))

## [2.3.0](https://github.com/lmatosevic/appweaver/compare/v2.2.0...v2.3.0) (2026-11-01)

### Features

* add API key scopes and JWT-only API key routes ([2ee8a38](https://github.com/lmatosevic/appweaver/commit/2ee8a382e102d1293e4a3f4cee37c1670ff72b25))

### Bug Fixes

* keep the given job ids of the queues and return the job a send repeats ([2976952](https://github.com/lmatosevic/appweaver/commit/297695283bd20eb01c78f9a485c8a64edec8da99))

## [2.2.0](https://github.com/lmatosevic/appweaver/compare/v2.1.2...v2.2.0) (2026-10-31)

### Features

* add authorization params for OAuth2 login flow ([2cd0930](https://github.com/lmatosevic/appweaver/commit/2cd093016910aa69cefadadc36a17264e87c2c77))
* add authorization params for OAuth2 login flow ([c4dca7e](https://github.com/lmatosevic/appweaver/commit/c4dca7ebb6321cf7bdee1509c87b67b920b54b07))
* Redis command timeout and circuit breaker, secure routes fail closed while Redis is down ([ebbba43](https://github.com/lmatosevic/appweaver/commit/ebbba4320274686d04703ffff3438ef294f91775))
* split the scaffold into a core application with data and web as default modules ([7240f20](https://github.com/lmatosevic/appweaver/commit/7240f205447b5c2398e4e86cc942dc26b6deae08))

### Bug Fixes

* rename flags for weaver generate command ([837abe9](https://github.com/lmatosevic/appweaver/commit/837abe9aeb286043b7b24de481610d0c41adb5d4))
* use weaver generate config schema for projects without data module ([34b83f6](https://github.com/lmatosevic/appweaver/commit/34b83f6c3ab2d58bfdcd04230355beef6ea66094))

## [2.1.2](https://github.com/lmatosevic/appweaver/compare/v2.1.1...v2.1.2) (2026-10-25)

### Bug Fixes

* suggest the logger names of the enabled modules in log.levels ([81432bf](https://github.com/lmatosevic/appweaver/commit/81432bf275234893b18a282ea79466697c7e6bba))
* update logging skills docs ([214cb6b](https://github.com/lmatosevic/appweaver/commit/214cb6b0eab2419134b4d4dc351835c565b9e558))

## [2.1.1](https://github.com/lmatosevic/appweaver/compare/v2.1.0...v2.1.1) (2026-10-25)

### Bug Fixes

* add default placeholder mailer sender email address for testing ([f50c18a](https://github.com/lmatosevic/appweaver/commit/f50c18a6ef6369c1cfcb460b74a1efdec597b44a))

## [2.1.0](https://github.com/lmatosevic/appweaver/compare/v2.0.2...v2.1.0) (2026-10-25)

### Features

* add log levels per module ([588ddcd](https://github.com/lmatosevic/appweaver/commit/588ddcd3068174171402728695beebc7d2085ece))

### Bug Fixes

* disable default slow DB query warning ([95b504b](https://github.com/lmatosevic/appweaver/commit/95b504b2f77aaac204e1c8539065f82075cafebe))
* improve module debug logging ([ea4cf54](https://github.com/lmatosevic/appweaver/commit/ea4cf54c10ee26c181795959ab3a3ab27b80e157))
* remove default email sender address scaffolding ([31c3160](https://github.com/lmatosevic/appweaver/commit/31c31602c8f6ced8db2e07ee8495ef3353bb99cf))

## [2.0.2](https://github.com/lmatosevic/appweaver/compare/v2.0.1...v2.0.2) (2026-10-25)

### Bug Fixes

* move default security keys location from keys to __keys__ directory ([b8674e3](https://github.com/lmatosevic/appweaver/commit/b8674e3b83000214dac846979174391bbb2f33e7))
* update how templates and locales are created depending on mailer module ([7575389](https://github.com/lmatosevic/appweaver/commit/75753899f789d4bbada7c2157bbea04d99ce75ae))
* update how templates and locales are created depending on mailer module ([1a1ce2f](https://github.com/lmatosevic/appweaver/commit/1a1ce2f48ee45c6e2428d624a188557895210f63))

## [2.0.1](https://github.com/lmatosevic/appweaver/compare/v2.0.0...v2.0.1) (2026-10-25)

### Bug Fixes

* dev server watch mode no longer restarts on file read ([d190c2e](https://github.com/lmatosevic/appweaver/commit/d190c2e46d1132c56f0ec94b82718d0b3b29de67))
* replace the --no-<module> flags with --exclude <modules...> ([ee6b541](https://github.com/lmatosevic/appweaver/commit/ee6b5411c903a59b6c11068ac96523d748a7c5d5))

## [2.0.0](https://github.com/lmatosevic/appweaver/compare/v1.12.2...v2.0.0) (2026-10-24)

### ⚠ BREAKING CHANGES

* @appweaver/create-weaver-app is renamed to
@appweaver/create, its create-weaver-app binary to create-appweaver, and
the scaffold API moves to @appweaver/create/scaffold.

* build: build, test and release the renamed scaffolder

* fix: name the scaffolder create-appweaver in its help and scripts

* docs: document the module tooling, weaver config and @appweaver/create

* fix: let the application replace the providers and services of the modules

The modules defined their providers and services with the override mode,
replacing a definition the application made before createApp, while a
later define of the application was ignored. They are now defined with
the new default mode of define: an existing definition is kept, and any
later definition under the same name replaces the default.

* feat!: declare the entry points of every package in its exports

Every package declares its entry points in the exports field of its
package.json, so Node refuses a deep import into the internals of a
package. The framework packages import what they share through the new
entry points: @appweaver/core/config and @appweaver/data/config hold the
config sections without loading the runtime or Prisma (the CLI and
prisma.config.ts use them), @appweaver/core/drivers the in-process
drivers, and @appweaver/core/internal and @appweaver/data/internal the
context, transaction scope, lifecycle and provider loading.
* a deep import of a file of an @appweaver package, such
as @appweaver/core/context/context, fails with
ERR_PACKAGE_PATH_NOT_EXPORTED. Import the package, or one of its entry
points (@appweaver/core/config, @appweaver/core/drivers,
@appweaver/core/internal, @appweaver/data/config,
@appweaver/data/internal, @appweaver/create/scaffold).

* feat!: load the seeders, translations, templates and config of the modules

The seeders, locales, templates and config fields of a module manifest
were declared but never read. Now:

- weaver seed runs the seeders of the modules before the ones of the
  application, each recorded under its module name (billing/1-plans),
  and a module declaring seeders keeps the Seeder model
- the LocaleService and the Handlebars engine read the translations and
  templates of the modules, overridden by the ones of the application
- the config sections a module lists are parsed when the application
  starts, those of a driver module only when one of its providers is
  selected
- moduleDirectories() of @appweaver/core returns the directories of the
  enabled modules, which the context now records
* the commands field of defineModule is removed, weaver
has no module subcommands. A module ships its own command line tool, or
a task run with weaver run.

* feat!: generate the JSON Schema of appweaver.json with weaver generate

The $schema of appweaver.json pointed to the hand-maintained schema.json
of @appweaver/common, which knew no section of a module package. Every
first-party manifest now lists its config sections, so discovering the
modules registers them: weaver generate writes appweaver.schema.json
from the enabled modules with the types (--config-schema-path,
--no-config-schema), and the application validates them when it starts.
The scaffolded projects, the samples and appweaver.example.json point
their $schema to ./appweaver.schema.json. @appweaver/web gets a config
entry point like core and data.
* packages/common/config/schema.json is removed. Point the
$schema of appweaver.json to ./appweaver.schema.json and run weaver
generate. An invalid config value of an enabled module now fails the
start of the application.

* docs: list the config entry point of @appweaver/web

* test: move the tests into the packages of their subjects

- the CacheService test moves to core, registering the models it reads
  without the factories of data
- the security helper test splits into data (helper) and web
  (access-util, and the OAuth2 flags of security-config)
- the schema tests of data running through the request validation and
  the error handler of the server stay in web, grouped under
  test/server/request-validation

* test: run the memory contract suite on RedisMemory

The suite runs on ioredis-mock, which runs the Lua script releasing a
lock too, so the Redis memory is held to the shared behavior of every
memory driver without a Redis server. It passes on a real Redis as
well.

* fix: honor --no-install for module packages and keep scaffold names modules

- weaver module add <package> --no-install adds the package to
  package.json and the lockfile only (npm --package-lock-only, bun
  --lockfile-only), instead of installing it anyway
- a name of the scaffold catalog is never taken for a package, even
  with a dash, while any other name without a scope, a slash or a dash
  stays a scaffold module, so a typo is reported as unknown rather than
  installed from the registry

* fix: give the file URLs of a storage their own time to live

The URL of a storage serving its files directly, i.e. a signed URL, was
valid for STORAGE_CACHE_TTL, the 24 hours the files route caches a
file for. It now expires after the new STORAGE_URL_TTL, 15 minutes by
default.

* refactor!: read the health listener config from the healthCheck section

The health listener of an application without a server read its own
health section (HEALTH_PORT, HEALTH_HOST) beside the healthCheck one of
the instance filters and the routes. Its keys join the healthCheck
section of core, which holds the instance filters too (healthConfig).
* HEALTH_PORT and HEALTH_HOST are renamed to
HEALTH_CHECK_PORT and HEALTH_CHECK_HOST (config.healthCheck.port and
config.healthCheck.host), and healthInstancesConfig is merged into
healthConfig.

* build: build @appweaver/testing without the types of Jest

The contract suites read describe, test, expect and the hooks from the
globals of the runner through a small type of their own, so the package
builds without @types/jest and declares no global its consumers on
Vitest or Bun would clash with.

* build: generate every framework model of data whatever the environment

npm run generate of packages/data emitted the API key and connected
account models only with the KEEP_DATABASE_TABLE flags of a local .env
copied from .env.example. A committed appweaver.json of the package,
never published, sets them, replacing the .env.example.

* chore: regenerate the config schemas of the samples

* fix: keep every definition of a shared config section path

configSections was keyed by the section path, so of two packages
defining the same path with their own keys (healthCheck in core and
web, security.oauth2 in data and web) only the last one was kept: weaver
config print, check and schema, and the schema of weaver generate, left
the keys of the other out. It is keyed by the path and the keys now.

* fix: reset the test database in weaver test setup

A PostgreSQL or MySQL test database outlives weaver test teardown, so
the next weaver test setup found the tables and the migration of the
last run, and prisma migrate dev failed asking to reset it. The setup
resets the test database before its initial migration.

* feat!: let the server of web decide whether it listens

createApp({ autoStartServer }), app.start(startServer) and the options
of onReady were the server concerns of core from before the web module.
The HttpServer of web listens unless the new SERVER_LISTEN key is
false, which the test environment of the samples and the scaffolded
projects sets, so the end-to-end tests serve app.server.inject() only,
and weaver run forces off.
* the autoStartServer parameter of createApp, the
startServer parameter of Application.start and the ReadyOptions of
OnReady.onReady are removed. Set server.listen to false (SERVER_LISTEN)
in the test environment instead of createApp({ autoStartServer: false }).

* feat: warn at startup about the images stored unprocessed

A file field with image options (dimensions, fit, quality) had them
silently ignored when no image processor was provided. Once the
resources are loaded, data warns naming the fields whose images are
stored as uploaded, and how to provide a processor.

* fix: register every model once in the resource registry

The registry belongs to the application, whose weaver generate
registers the models of the enabled modules too, so a module package
shipping its own ResourceRegistry augmentation would declare its models
twice. weaver generate never writes the registry in a module package
(an appweaver.module field in its package.json), and in an application
it leaves out, with a warning, the models of a module package whose
declaration files register them already.

* refactor: enable the core module directly in the discovery

firstPartyModules held only the manifest of core since the split, the
module every other one builds on, so the discovery enables it directly.

* fix: discover the TypeScript manifests of the local modules from the sources

weaver generate and weaver test setup discover the modules from the
sources, but requireModule rewrote the path of a local manifest from
.ts to the .js of a build, so any project with a local module failed
with MODULE_INVALID. The sources are now required as they are.

* fix: declare every package the published code and types of the drivers need

- @appweaver/redis and @appweaver/nodemailer require @sinclair/typebox
  in their config sections, which only resolved through the hoisting of
  @appweaver/common
- the FileService types of @appweaver/data imported @fastify/multipart,
  a dependency of web only, so an application without web typed them as
  any; data declares the uploaded parts it reads itself (UploadedFile,
  UploadPart), which the parts of @fastify/multipart satisfy

* fix: skip only the missing seeders directory in weaver seed

A missing seeders directory, i.e. of an application whose seeders all
come from its modules, stopped weaver seed before any seeder ran, and it
still exited with 0. The directory is skipped with a warning, its
recorded seeders are not reported as deleted (nor removed by
--fix-warnings), and only no accessible directory at all stops it.

* fix: match the drivers of a second copy of @appweaver/common

A module package loading its own copy of @appweaver/common, i.e. linked
with npm link or installed with a mismatched version, declared its
providers with a contract class the application did not compare equal,
so auto silently fell back to the driver of core, and its classes
carried lifecycle symbols the application did not know.

- the providers are matched to a contract by its name, like the
  definitions
- the framework symbols are registered globally (Symbol.for)
- the discovery warns about a module package resolving its own copy of
  common, and about a working directory without a package.json, where
  no module package is enabled

* fix: keep the seeder and the tasks off the server and the health port

- the lifecycle manager created every ready and shutdown service with
  itself, so weaver seed built the Fastify server of web, with the Redis
  client of its rate limit; the ready services are created by ready(),
  and only the created services are shut down and destroyed
- weaver run turns the health listener off, which an application the
  task runs beside may already listen on, and the listener stays off
  beside the server of web, which answers the health routes itself
- weaver generate keeps the model of the project over a model of a
  module with its name, as the application does when it loads them

* build: publish the packages in their dependency order and lock new ones

- the packages publish after the ones they depend on (common before
  core, create before cli), and a version the registry already has is
  skipped, so a release failing halfway publishes the rest when run
  again
- lock-samples adds the entries of the released packages a sample needs
  but its lockfile lacks, i.e. the packages of 2.0 published for the
  first time, and their ranges to the root workspace of bun.lock, so npm
  and bun never ask the registry for a package published seconds before

* docs: correct the examples, the install steps and the references for 2.0

- the example config files: the routes pattern *routes.ts of the code,
  no DATABASE_GENERATED_TYPES_PATH, arrays and no null values where the
  schema wants them, so appweaver.example.json validates against its
  $schema, no APP_MODULES path that does not exist, and the missing
  DATABASE_TYPE and Apple private key and client secret keys
- configuration.md: CACHE_MAX_SIZE, the resource pattern defaults, the
  process environment in the load order, the health listener beside web
  and in weaver run
- the manual install steps install the Prisma driver adapter, and the
  CLI and prisma as dependencies, as the scaffold does
- cli.md names the config keys of the defaults, and documents the
  module seeders and the missing seeders directories
- the default mode of define, which append adds beside
- AGENTS.md: the tokens and the prerelease of the release, the GitHub
  release, the client/angular entry point and db:recreate
- the helpdesk sample no longer depends on @appweaver/bullmq, which
  enabled the Redis module its README says it runs without

* style: spread the lifecycle hooks into the promise aggregations

* chore(samples): regenerate the config schema of the helpdesk sample

Without @appweaver/bullmq it no longer enables the Redis module, so the
memory.redis section leaves its schema.

* the factories, the resource services, the database and
the auth data model are imported from @appweaver/data, the server, the
routes, the authentication and the errors from @appweaver/web, and the
drivers come from their packages, so an application installs
@appweaver/data, @appweaver/web and the drivers it uses instead of their
libraries. The companion packages of the scaffolder no longer include
BullMQ, Cron, Handlebars, IoRedis and Nodemailer, the scaffold modules
install the driver packages, and the secondary API key, connected account
and health check filter keys moved into the sections of their packages.

* test: run the tests against the sources of every package

The tests of a package import the other packages by name, which resolved to
their built copies, so a test moved up a package covered nothing of the
code it tests. Jest now maps every @appweaver package to its sources, one
instance of each module shared by all the packages.

* docs: document the packages of the split

* currentAuthUser, currentAuthType and currentAuthSource
are exported from the auth context of @appweaver/core instead of the
security helpers, and the request context of @fastify/request-context no
longer holds the authUser, authType, authSource and apiKey values.

* refactor: translate the library errors with registered translators

The problem details of the API no longer import the Prisma error helpers.
A module registers the translator of the errors of its library with
defineErrorTranslator of @appweaver/common, and the error handler applies
the translator matching an error, i.e. the database translator turning a
Prisma error into a DatabaseError naming the violated constraint. A
translator also describes the error, shown only where it allows.

The int, float and bool config helpers accept the values a section
parsed already.

* feat!: load the application from module manifests

Every part of the framework is now a module declared with defineModule:
core, data, web and the drivers that become their own packages (redis,
bullmq, cron, nodemailer, handlebars, sharp). The modules are discovered
from the package.json dependencies (the appweaver.module field), the local
manifests of app.modulesPattern and the paths of app.modules, ordered by
their requires, and app.modulesDisabled opts any of them out, i.e.
@appweaver/web for an application without a server.

- Providers are selected by name, with `auto` picking the driver of an
  enabled module and `none` disabling a contract.
- The HTTP server is the HttpServer lifecycle service of the web module,
  started on the new onReady hook and closed on onShutdown.
- Core answers health checks without web on health.port, and
  `weaver run <file>` runs one-shot tasks.
- The driver contracts are tightened before they are frozen: Storage
  takes the content type and may serve URLs, Mailer has one attachment
  shape with the sender, cc, bcc and reply-to, Queue and Scheduler take
  driver-neutral options, and the new ImageProcessor contract replaces the
  direct sharp calls.
- The framework models reach only the applications using them.
* the provider keys take provider names (`auto` by
default) instead of module paths, MAILER_ENABLED and SCHEDULER_ENABLED are
replaced by `provider: "none"`, and APP_AUTOLOAD_MODULES by APP_MODULES.
The Redis contract is merged into Memory (MEMORY_PROVIDER=redis, the URL
under MEMORY_REDIS_URL), RedisCache is removed, the redis security store
is the memory store, and RATE_LIMIT_STORE takes `auto` or `local`.
context.server is removed (the server is inject(HttpServer).instance),
Application.start resolves to nothing, and the createApp options
modulePaths and autoLoadModules are renamed appFilesPattern and
autoLoadAppFiles. Mailer, Queue and Scheduler lose their driver type
parameters, processImage and isProcessableImage are removed, and the
Role, Permission, API key, one-time token, connected account, File and
Seeder models are generated only when the application uses them
(`weaver generate --no-prune` keeps them).

* docs: document the modules, the provider names and weaver run

* the config keys are no longer properties of config, but
of the sections exported by @appweaver/common (appConfig, logConfig) and
@appweaver/core (serverConfig, databaseConfig, securityConfig, ...), i.e.
config.SERVER_PORT becomes serverConfig.PORT. config keeps only the env,
str, int, float, bool and arr helpers, and the Config type is removed.
The error classes (ResourceError, AuthError, FileError, ...) and
defineErrors are exported by @appweaver/common instead of
@appweaver/core.

* create-weaver-app creates a project without the optional
modules unless they are added with --add or --all, the --no-redis,
--no-queue, --no-mailer, --no-templates, --no-locales, --no-docker and
--no-cron flags now only leave a module out of --all (--no-cron is
--no-scheduler), and the weaver update command is replaced by weaver
upgrade.

* refactor: replace date-fns and load sharp lazily

date-fns (28 MB) was used by two files. The period arithmetic of the
resource aggregations moves to core/resource/utils/date-util.ts, which
keeps the local time semantics of date-fns v4, and the yearWeek and
yearDay variables of the name patterns are computed in UTC, like the
other date variables next to them.

sharp is loaded on the first processed image instead of at the import of
@appweaver/core, so an application without image processing never loads
the native module.

* docs: remove the modularization plan

The plan is carried out by the 2.0 changes, which AGENTS.md, SKILL.md
and the references document.

### Features

* 2.0 stage 1, scaffold modules, weaver upgrade, drop date-fns ([5d1f361](https://github.com/lmatosevic/appweaver/commit/5d1f3610b2c64814c88cebc26f96ca2fc278add8)), closes [#10](https://github.com/lmatosevic/appweaver/issues/10) [#10](https://github.com/lmatosevic/appweaver/issues/10)
* add module tooling, contract suites, weaver config, and create CLI ([a66dc04](https://github.com/lmatosevic/appweaver/commit/a66dc040c0dc9357bfe3d9a0495a92801670392e))
* refactor the module system inside core package ([91e86a0](https://github.com/lmatosevic/appweaver/commit/91e86a0f41042416ae557b181ea0fa4a1ea1538d))
* split core package into data, web and driver packages ([76a8a49](https://github.com/lmatosevic/appweaver/commit/76a8a49db2abad85f0288b692b5552455cd276c2))
* split the config into sections and move the errors to common ([16e2a23](https://github.com/lmatosevic/appweaver/commit/16e2a239f2cf0acec11c3f8b3231bc824e5ac76a))

### Bug Fixes

* log database unreachable error on application startup ([215e182](https://github.com/lmatosevic/appweaver/commit/215e182352238f937e1e55c3408cb6ada1fa2548))
* reformat skill docs, update generate CLI command logging ([20a7ed5](https://github.com/lmatosevic/appweaver/commit/20a7ed5870e53a5ed8d51e6bd309ae9a44f77706))
* resolve process gone errors ([c35f9ef](https://github.com/lmatosevic/appweaver/commit/c35f9ef8de627ee1911076401827118c2d416e03))
* shorten the import paths ([76e3288](https://github.com/lmatosevic/appweaver/commit/76e3288ad2d9067943c68058c2f510ffb4d17e94))

## [1.12.2](https://github.com/lmatosevic/appweaver/compare/v1.12.1...v1.12.2) (2026-10-18)

### Bug Fixes

* corrected skill files ([dd9e020](https://github.com/lmatosevic/appweaver/commit/dd9e02084e07ce2d195cca384034d2ad8abcfcb2))

## [1.12.1](https://github.com/lmatosevic/appweaver/compare/v1.12.0...v1.12.1) (2026-10-18)

### Bug Fixes

* bump fastify version to 5.12.7 ([6b8e2f8](https://github.com/lmatosevic/appweaver/commit/6b8e2f8a89d0825b8b892038bf2039dbd3237a4f))

## [1.12.0](https://github.com/lmatosevic/appweaver/compare/v1.11.3...v1.12.0) (2026-10-18)

### Features

* add a template engine and translations for emails, pages and exports ([b02a202](https://github.com/lmatosevic/appweaver/commit/b02a202f49f8d577050e8f85de7f574f44837464))

### Bug Fixes

* enable AI agents to run prisma reset command in dev or test env ([3c429fd](https://github.com/lmatosevic/appweaver/commit/3c429fd4d996d64cf06177d7f984004c6fa76981))
* enable email bulk sending with template engine and extract twoFactorAuth to enum ([67669f1](https://github.com/lmatosevic/appweaver/commit/67669f1dd2c61fd4bf5d628f3acc7ad282b82a7b))

## [1.11.3](https://github.com/lmatosevic/appweaver/compare/v1.11.2...v1.11.3) (2026-10-14)

### Bug Fixes

* speed up server startup by reusing validators and narrowing serializer schemas ([cfd1a98](https://github.com/lmatosevic/appweaver/commit/cfd1a9800d84a42781a569e3ea88b697b23cfd96))

## [1.11.2](https://github.com/lmatosevic/appweaver/compare/v1.11.1...v1.11.2) (2026-10-14)

### Bug Fixes

* stop Swagger UI from inlining the nested query filters ([17d4df7](https://github.com/lmatosevic/appweaver/commit/17d4df79377d4484d03d018aee32c85e8651d50a))

## [1.11.1](https://github.com/lmatosevic/appweaver/compare/v1.11.0...v1.11.1) (2026-10-13)

### Bug Fixes

* add support for replace and bulkReplace route configs ([f03c17a](https://github.com/lmatosevic/appweaver/commit/f03c17a53badb735df3e509b4d2e96ebb8cb0989))
* allow appweaver.json config to have per environment settings in the same file ([2f83586](https://github.com/lmatosevic/appweaver/commit/2f83586bb4ef3808fcd9dd4a6ec0000b4ae3c0d0))
* remove circular imports and tidy code quality across packages ([6eee56b](https://github.com/lmatosevic/appweaver/commit/6eee56b6dd8fa39b9ec468eb10596b9efad8248e))

## [1.11.0](https://github.com/lmatosevic/appweaver/compare/v1.10.2...v1.11.0) (2026-10-11)

### Features

* add bulk create, update, and delete resource routes ([d45775f](https://github.com/lmatosevic/appweaver/commit/d45775f80e4ffbbe8e845e2ff4b664b283b43e7d))
* add Cloudflare Turnstile bot check support ([e2e1ab1](https://github.com/lmatosevic/appweaver/commit/e2e1ab10b883d770294ca79f60f6f5d9c53c5ae3))
* serve resource updates as PATCH and whole replacements as PUT ([9e7bdfa](https://github.com/lmatosevic/appweaver/commit/9e7bdfabd3e74a41540e56fb98a0d9e196d32e16))

### Bug Fixes

* add config to return full list of resources from bulk endpoints ([74875d7](https://github.com/lmatosevic/appweaver/commit/74875d776207bd43ba769717d9f1eb14a260de28))
* update @fastify/jwt version (CVE) ([3b71328](https://github.com/lmatosevic/appweaver/commit/3b71328900aec498380f6a42a690dbc63fa9f3e5))

## [1.10.2](https://github.com/lmatosevic/appweaver/compare/v1.10.1...v1.10.2) (2026-10-11)

### Bug Fixes

* update Angular client HTTP handler to support client errors ([7309d0d](https://github.com/lmatosevic/appweaver/commit/7309d0d6418e1e5c7f1d94f8f19bdfdf88210046))

## [1.10.1](https://github.com/lmatosevic/appweaver/compare/v1.10.0...v1.10.1) (2026-10-11)

### Bug Fixes

* correctly detect bun's TypeScript runtime ([191eb62](https://github.com/lmatosevic/appweaver/commit/191eb62e2ccfaf47b1a1311c42f2c543331e3b57))

## [1.10.0](https://github.com/lmatosevic/appweaver/compare/v1.9.0...v1.10.0) (2026-10-11)

### Features

* implement new RFC 9457 error system per core modules ([afbe024](https://github.com/lmatosevic/appweaver/commit/afbe024e2124f1100cf7669967ab84778a096d06))

### Bug Fixes

* reject unknown fields and operators on API request ([83da25a](https://github.com/lmatosevic/appweaver/commit/83da25a57d28c806f7d13caae200bdc14ab32042))
* support JSON config variable expansions and restructure create app initial docker-compose setup ([83d9894](https://github.com/lmatosevic/appweaver/commit/83d98944b42f728ea3b38d688de2bef46849d49c))
* use real schema for validating nested relations on create and update and allow returning multiple validation errors ([453011b](https://github.com/lmatosevic/appweaver/commit/453011b8099c643655bf51c00156ed1ecc287956))

## [1.9.0](https://github.com/lmatosevic/appweaver/compare/v1.8.2...v1.9.0) (2026-10-04)

### Features

* hash passwords with Argon2ID and rehash outdated hashes on login ([e203e0e](https://github.com/lmatosevic/appweaver/commit/e203e0e087fc9ec089fe4192f99c038c4f94b95d))

## [1.8.2](https://github.com/lmatosevic/appweaver/compare/v1.8.1...v1.8.2) (2026-10-04)

### Bug Fixes

* pass resource methods through the Angular client ([cd4bb78](https://github.com/lmatosevic/appweaver/commit/cd4bb78236635551568f38e39f844d181b8b1af1))

## [1.8.1](https://github.com/lmatosevic/appweaver/compare/v1.8.0...v1.8.1) (2026-10-04)

### Bug Fixes

* correct skills and docs errors, database client injection helper, minor security fixes ([b645f21](https://github.com/lmatosevic/appweaver/commit/b645f2148191d12f3f8fd1d9262fb6b83b62a71f))

## [1.8.0](https://github.com/lmatosevic/appweaver/compare/v1.7.0...v1.8.0) (2026-10-04)

### Features

* add database transaction runner for service methods ([be9aa5a](https://github.com/lmatosevic/appweaver/commit/be9aa5a5da81716001aa69b3c4774c320096d00e))
* add default route configs ([b9c839d](https://github.com/lmatosevic/appweaver/commit/b9c839d55d629169076e2efd99bccd98c02a1f32))
* add query and aggregate route support for GET and/or POST methods ([37a425f](https://github.com/lmatosevic/appweaver/commit/37a425f652b365fd3a080f4cfcb6b0bef16e1000))

## [1.7.0](https://github.com/lmatosevic/appweaver/compare/v1.6.4...v1.7.0) (2026-10-03)

### Features

* harden security defaults, resolve env names and add internal policy access ([5021d72](https://github.com/lmatosevic/appweaver/commit/5021d725edd1f7576f25dddf466f23dbe29bd6a5))
* hash passwords with native scrypt, pin package peer ranges, and harden the Dockerfiles ([b477984](https://github.com/lmatosevic/appweaver/commit/b47798490c83a3c5945719e710e096f5c30cb36b))
* infer model types from a registry, add service lookups, and unify key-value APIs ([7040459](https://github.com/lmatosevic/appweaver/commit/704045907f00dc60fbe0623f9d1410e792fff9eb))
* use kebab-case CLI flags, fix API key cache bypass, and add security tests ([9617da6](https://github.com/lmatosevic/appweaver/commit/9617da6d877b6dcc4daf534415c134c5dfc92d1a))

### Bug Fixes

* correct generated enum types, dependency injection, and app lifecycle ([5a11697](https://github.com/lmatosevic/appweaver/commit/5a11697304550752a07cb046393d87910bc82950))

## [1.6.4](https://github.com/lmatosevic/appweaver/compare/v1.6.3...v1.6.4) (2026-10-03)

### Bug Fixes

* refactor generated docker-compose.yml for scaffolded apps ([39071d9](https://github.com/lmatosevic/appweaver/commit/39071d9a33f91b89bb0e30261010123121f207b8))
* refactor generated docker-compose.yml for scaffolded apps ([683e4ea](https://github.com/lmatosevic/appweaver/commit/683e4eaa49278439e9e3e8c264f20bcdc55107fd))

## [1.6.3](https://github.com/lmatosevic/appweaver/compare/v1.6.2...v1.6.3) (2026-10-03)

### Bug Fixes

* enable updating of companion and tooling packages using weaver CLI ([b314767](https://github.com/lmatosevic/appweaver/commit/b3147678ced026e21c8b6ecb811f06834ed85452))

## [1.6.2](https://github.com/lmatosevic/appweaver/compare/v1.6.1...v1.6.2) (2026-10-03)

### Bug Fixes

* security update for npm packages ([86936e6](https://github.com/lmatosevic/appweaver/commit/86936e6ea929ec0d2a76900a5c148d2305199966))

## [1.6.1](https://github.com/lmatosevic/appweaver/compare/v1.6.0...v1.6.1) (2026-09-27)

### Bug Fixes

* add graceful exit handler to dev mode ([b9810b8](https://github.com/lmatosevic/appweaver/commit/b9810b895c834a5784c3ae9ffba917f3788db6e6))
* keep docker-compose escapes and Bun test files in create-weaver-app templates ([33a8100](https://github.com/lmatosevic/appweaver/commit/33a8100a937d4c152b05379822b4d01922de08c8))
* limit the Bun test coverage of create-weaver-app projects to the sources ([88767f7](https://github.com/lmatosevic/appweaver/commit/88767f7529ce1f2b015dd163e40f6c4111236d38))
* update schema generation logic, constraint checks and skill files to reflect correct behavior ([793e15b](https://github.com/lmatosevic/appweaver/commit/793e15bf2c15edd6861a4124c6e14257fe9ff676))
* wire create-weaver-app database and Redis connections to docker-compose ([d4d9db8](https://github.com/lmatosevic/appweaver/commit/d4d9db89dd1f0d3a7f50432fa1ae1fab9c928246))

## [1.6.0](https://github.com/lmatosevic/appweaver/compare/v1.5.1...v1.6.0) (2026-09-26)

### Features

* implement Redis fallbacks for cache and rate limiting ([306ced9](https://github.com/lmatosevic/appweaver/commit/306ced9263cb3b67cdfa503b8460b9ba55171960))

### Bug Fixes

* fix stale auth user cache and health check message hiding ([4c350e2](https://github.com/lmatosevic/appweaver/commit/4c350e219839c0b745e8a357b98b91a47e798cc6))
* make create-weaver-app configuration generation based on disabled service flags ([32b8283](https://github.com/lmatosevic/appweaver/commit/32b8283df0763c2436d6dcb93d364bf168e23555))
* use seconds to compare JWT token issue times ([f157a80](https://github.com/lmatosevic/appweaver/commit/f157a80af32512813cabeff2c8b75182d1370669))

## [1.5.1](https://github.com/lmatosevic/appweaver/compare/v1.5.0...v1.5.1) (2026-09-20)

### Bug Fixes

* correct cli skill content ([9e54a19](https://github.com/lmatosevic/appweaver/commit/9e54a19883a74ca3a5cc6a2722625a8bc39236e4))

## [1.5.0](https://github.com/lmatosevic/appweaver/compare/v1.4.1...v1.5.0) (2026-09-19)

### Features

* add database indexes for common resource use-cases ([a604409](https://github.com/lmatosevic/appweaver/commit/a60440940f5f01b2f42cec529d622cf62fd10103))
* add soft delete feature for resource models ([ffa90c1](https://github.com/lmatosevic/appweaver/commit/ffa90c110da2401486316f4eb5d851d6173da8d6))

## [1.4.1](https://github.com/lmatosevic/appweaver/compare/v1.4.0...v1.4.1) (2026-08-23)

### Bug Fixes

* enable nested relation output support and remove hidden properties from export ([c3e9800](https://github.com/lmatosevic/appweaver/commit/c3e9800da8f0ea3d4afb4b131b4f199c9cd66d05))
* refactor the relation models for circular dependency support, fix client optional type generation, add logger sync config ([c48c16f](https://github.com/lmatosevic/appweaver/commit/c48c16f5f7960bfd126d55fd7b61945bddba3514))

## [1.4.0](https://github.com/lmatosevic/appweaver/compare/v1.3.1...v1.4.0) (2026-08-16)

### Features

* add cursor-based pagination and string generator default constraints ([5769dee](https://github.com/lmatosevic/appweaver/commit/5769dee45c324de3e6eb873abaea53509566fed7))
* add index ordering support ([48afc55](https://github.com/lmatosevic/appweaver/commit/48afc555be83eb4bec9038c97cc9fc21b6d895e0))
* enable support for string primary ID type ([137f4e1](https://github.com/lmatosevic/appweaver/commit/137f4e1c1761e57ef3cd12477978154f837e37af))
* generate types for model resource service ([6d8f30e](https://github.com/lmatosevic/appweaver/commit/6d8f30efd3592b8bcc452bf39d6f89382478c3e6))
* implement file storage support on new auth user registration ([6d1127e](https://github.com/lmatosevic/appweaver/commit/6d1127ec7ea1a782a4448777e2dd1e4cf5729c71))

## [1.3.1](https://github.com/lmatosevic/appweaver/compare/v1.3.0...v1.3.1) (2026-08-15)

### Bug Fixes

* update client to generate type literals for enums and hoist shared complex types ([05efd3e](https://github.com/lmatosevic/appweaver/commit/05efd3eab478779d10ed5cc8dfaf48485716616a))

## [1.3.0](https://github.com/lmatosevic/appweaver/compare/v1.2.1...v1.3.0) (2026-08-15)

### Features

* add ConnectedAccounts model which links auth users with OAuth2 providers ([d4e307b](https://github.com/lmatosevic/appweaver/commit/d4e307be808091836366027e4e7e3159508771c3))
* implement Apple, Microsoft, LinkedIn, X, GitHub, GitLab OAuth2 integrations ([0ba90e1](https://github.com/lmatosevic/appweaver/commit/0ba90e1c4589e468445719e925ecd5277a72fa6e))

### Bug Fixes

* extract aggregate types into a dedicated module in common types package ([f202726](https://github.com/lmatosevic/appweaver/commit/f202726be9df7194b6755d6772fcc75dcd0402b8))

## [1.2.1](https://github.com/lmatosevic/appweaver/compare/v1.2.0...v1.2.1) (2026-08-09)

### Bug Fixes

* remove duplicated enums from generated client types and fix sort extraction logic ([cd0be8b](https://github.com/lmatosevic/appweaver/commit/cd0be8b259fd76b01649b5912206ab994a2095a1))

## [1.2.0](https://github.com/lmatosevic/appweaver/compare/v1.1.6...v1.2.0) (2026-08-09)

### Features

* implement create and update input options for relational models ([bc2cd5b](https://github.com/lmatosevic/appweaver/commit/bc2cd5bd0a87ff3b5f39b1fef4ce50c59ec3c2b8))
* implement query filter schema and type support for query, aggregate and export actions ([3829e3e](https://github.com/lmatosevic/appweaver/commit/3829e3e7a1e2de33941ba1488cd522bccc09baf1))
* implement sort and aggregate type support for resource actions ([2f3c8ff](https://github.com/lmatosevic/appweaver/commit/2f3c8ff5e5299ef84c85c3eb32ba146358b6e736))
* refactored model relation sytax for oneToOne, oneToMany and manyToMany types ([98086b9](https://github.com/lmatosevic/appweaver/commit/98086b980bbb9f47bb78bf25882eff73f0c72ac1))

### Bug Fixes

* bug fixes in export and resource services ([c291971](https://github.com/lmatosevic/appweaver/commit/c291971440348c048125a20434813951998a92ae))
* refactor Resource Service by separating aggregation, filtering and relation handling logic to utility files ([99e4969](https://github.com/lmatosevic/appweaver/commit/99e4969febdcdecc592f4465dcb15bea5605834c))
* replace `create` and `update` flags with `allowCreate` and `allowUpdate` in relation input configuration ([38fdb29](https://github.com/lmatosevic/appweaver/commit/38fdb2960bffbd77fd679b8a98f4bd12279b68ff))

## [1.1.6](https://github.com/lmatosevic/appweaver/compare/v1.1.5...v1.1.6) (2026-08-02)

### Bug Fixes

* add comprehensive unit tests for core package modules and fix bugs ([06c9980](https://github.com/lmatosevic/appweaver/commit/06c998082fb2f48ddd47ef2ee1e991c9cb412129))
* fix request path in verify2FACode client method ([e5c462a](https://github.com/lmatosevic/appweaver/commit/e5c462a5ff2777a92a47fc3b21d3c1fbd2f47dce))
* update dependencies across packages, add allowScripts/trustedDependencies configurations for build compatibility ([8f9fbd2](https://github.com/lmatosevic/appweaver/commit/8f9fbd20dfbbdc52edc2d447e186b473b503d8e1))

## [1.1.5](https://github.com/lmatosevic/appweaver/compare/v1.1.4...v1.1.5) (2026-08-02)

### Bug Fixes

* bump Prisma packages to 7.9.1 and update related dependencies ([3b32c4e](https://github.com/lmatosevic/appweaver/commit/3b32c4ebbccb2661ac0dcddeeb6dff64d7cf5a2c))

## [1.1.4](https://github.com/lmatosevic/appweaver/compare/v1.1.3...v1.1.4) (2026-08-02)

### Bug Fixes

* add reserved storage path validation and enforcement ([e337c0a](https://github.com/lmatosevic/appweaver/commit/e337c0a5bc40eb6934ecd8913e65bbddd5035fd1))
* add unit tests for common package and enforced .test.ts naming convention for test files ([1b0175b](https://github.com/lmatosevic/appweaver/commit/1b0175bd7781bd516066e23c0b4335db29da4912))
* implement secure file storage utilities and permissions handling ([2d2adc4](https://github.com/lmatosevic/appweaver/commit/2d2adc4571ab449962d81316045e9642dc9565d4))
* refactor makeHash function to unify stream, buffer, and string handling ([25184bc](https://github.com/lmatosevic/appweaver/commit/25184bc2b09ca22040f850786803de890aa28e63))
* update test config to set log level to silent ([feb1e70](https://github.com/lmatosevic/appweaver/commit/feb1e70ed512bc6e7e2157fcc91bdb8a20241840))

## [1.1.3](https://github.com/lmatosevic/appweaver/compare/v1.1.2...v1.1.3) (2026-08-01)

### Bug Fixes

* add docker volumes for storage and logs in migration and seed services ([a7724e4](https://github.com/lmatosevic/appweaver/commit/a7724e4df9bf66f33f1d45dfe80d60f5124429e9))

## [1.1.2](https://github.com/lmatosevic/appweaver/compare/v1.1.1...v1.1.2) (2026-08-01)

### Bug Fixes

* change File checksum maxLength to 127 ([1cd19ff](https://github.com/lmatosevic/appweaver/commit/1cd19ff4a1f857f8378a6be6b0a9f24616c2ffcc))

## [1.1.1](https://github.com/lmatosevic/appweaver/compare/v1.1.0...v1.1.1) (2026-08-01)

### Bug Fixes

* make File resource checksum required ([56ec5f3](https://github.com/lmatosevic/appweaver/commit/56ec5f3be89e0e72babc18e2e5cfd0dfebe2dd9a))

## [1.1.0](https://github.com/lmatosevic/appweaver/compare/v1.0.25...v1.1.0) (2026-08-01)

### Features

* add file integrity checksum calculation for file resource ([487bc45](https://github.com/lmatosevic/appweaver/commit/487bc457aeac36b36386f1530489ee84fd238d93))
* add mapping of virtual fields for any custom API response ([e1a22f0](https://github.com/lmatosevic/appweaver/commit/e1a22f0f88dc868b75ba8b93d208c70d1e7b0e4d))
* add OAuth2 check before registration function and avatar resolving ([e49c162](https://github.com/lmatosevic/appweaver/commit/e49c16297e750e28057a8d5f54d691a98b41d94d))

### Bug Fixes

* regenerate core prisma models and merge checksum with hash function ([7b106f4](https://github.com/lmatosevic/appweaver/commit/7b106f47825cba6feb5fa33a5e104304d2adebf1))

## [1.0.25](https://github.com/lmatosevic/appweaver/compare/v1.0.24...v1.0.25) (2026-07-26)

### Bug Fixes

* update create-weaver-app to create reference in AGENTS.md file to the GUIDELINES.md from skills directory ([0b38e06](https://github.com/lmatosevic/appweaver/commit/0b38e060b39f778071c5f501428e44a0c3379d56))

## [1.0.24](https://github.com/lmatosevic/appweaver/compare/v1.0.23...v1.0.24) (2026-07-19)

### Bug Fixes

* add --noGuidelines flag support and update skill/guidelines handling logic ([f7f0116](https://github.com/lmatosevic/appweaver/commit/f7f0116aa0c06879b262e7a36869f40a3de1cd73))
* add dual CJS/ESM module support in @appweaver/client and update build scripts ([8b2354c](https://github.com/lmatosevic/appweaver/commit/8b2354c72fd53372d7a79fdcce82e12854f71932))
* add explicit typing for updateSkill ([09d0bd4](https://github.com/lmatosevic/appweaver/commit/09d0bd49bfd8ff7c5e99e91aea06e098d6f52224))

## [1.0.23](https://github.com/lmatosevic/appweaver/compare/v1.0.22...v1.0.23) (2026-07-18)

### Bug Fixes

* enable support for create-weaver-app docker-compose database specific service and volumes ([87b749b](https://github.com/lmatosevic/appweaver/commit/87b749b26ccb437bdc485aa9c03ef648b4186824))
* separete fetchClient and angularClient import paths in @appweaver/client module ([ab1602a](https://github.com/lmatosevic/appweaver/commit/ab1602ab6e9aaf96018505290a9a36d684aed68a))

## [1.0.22](https://github.com/lmatosevic/appweaver/compare/v1.0.21...v1.0.22) (2026-07-06)

### Bug Fixes

* add support for image rotation based on EXIF data ([7dc8287](https://github.com/lmatosevic/appweaver/commit/7dc8287481200029846c2e06222a16618cd5245c))

## [1.0.21](https://github.com/lmatosevic/appweaver/compare/v1.0.20...v1.0.21) (2026-07-05)

### Bug Fixes

* fix variable expansion to include all env variables from the current process ([7bd5461](https://github.com/lmatosevic/appweaver/commit/7bd5461b4f769537351a9d621a89761c58b193a5))

## [1.0.20](https://github.com/lmatosevic/appweaver/compare/v1.0.19...v1.0.20) (2026-07-05)

### Bug Fixes

* add dotenv-expand for env variable expansion support ([d981505](https://github.com/lmatosevic/appweaver/commit/d981505c101cd95d87f96b9b79b8190612bdd95b))
* add flag --noDocker to avoid creating docker and docker-compose.yml files when scaffolding new app ([58dc5f1](https://github.com/lmatosevic/appweaver/commit/58dc5f13a72c049be83ea01677aeed4d31169841))
* update start.sh scripts to use direct weaver cli commands, fix port mapping and add seeder service in docker-compose template ([9f09d74](https://github.com/lmatosevic/appweaver/commit/9f09d74629560959504cffca14ead170a189e1b7))

## [1.0.19](https://github.com/lmatosevic/appweaver/compare/v1.0.18...v1.0.19) (2026-07-05)

### Bug Fixes

* add build context to migration service in docker-compose template ([2278fcd](https://github.com/lmatosevic/appweaver/commit/2278fcdfbc72998779fc5dd31133ea142a898654))

## [1.0.18](https://github.com/lmatosevic/appweaver/compare/v1.0.17...v1.0.18) (2026-07-05)

### Bug Fixes

* fixed docker-compose template for scaffolding new app ([c92231d](https://github.com/lmatosevic/appweaver/commit/c92231d2af01fec6640244ab816b84d5ec2c0675))

## [1.0.17](https://github.com/lmatosevic/appweaver/compare/v1.0.16...v1.0.17) (2026-07-05)

### Bug Fixes

* add image compression and resizing support for file uploads, update dependencies, and improve Docker configurations ([fba36cb](https://github.com/lmatosevic/appweaver/commit/fba36cb97508bf48e5a9913d43ce689007e40132))

## [1.0.16](https://github.com/lmatosevic/appweaver/compare/v1.0.15...v1.0.16) (2026-07-05)

### Bug Fixes

* add file config property to control automatic file cleanup on owning resource deletion ([7d266ac](https://github.com/lmatosevic/appweaver/commit/7d266ac8cdfbcf3384a7f3d200de368902808843))

## [1.0.15](https://github.com/lmatosevic/appweaver/compare/v1.0.14...v1.0.15) (2026-07-05)

### Bug Fixes

* ensure correct process management in bun watch mode ([dfa0c01](https://github.com/lmatosevic/appweaver/commit/dfa0c015a11b48e7a3430c9971ef74358e9697bb))

## [1.0.14](https://github.com/lmatosevic/appweaver/compare/v1.0.13...v1.0.14) (2026-07-05)

### Bug Fixes

* replace tree-kill with fkill package, improve process handling, and update dependencies ([a5fb6e3](https://github.com/lmatosevic/appweaver/commit/a5fb6e33e6c670d8b30854f0247a7238a176029b))

## [1.0.13](https://github.com/lmatosevic/appweaver/compare/v1.0.12...v1.0.13) (2026-07-04)

### Bug Fixes

* move rxjs to dependencies and remove redundant peerDependency ([2f7749b](https://github.com/lmatosevic/appweaver/commit/2f7749b2595bbaac432cc18f457377971435d8b1))
* sanitize client class name and add CamelCase conversion utility, removed optional flag for RxJs dependency ([9e356d6](https://github.com/lmatosevic/appweaver/commit/9e356d6c569a02af71273f8420afeab2e27b492d))

## [1.0.12](https://github.com/lmatosevic/appweaver/compare/v1.0.11...v1.0.12) (2026-07-04)

### Bug Fixes

* update .gitignore in default template to exclude AI agent local only files ([ce0b0a0](https://github.com/lmatosevic/appweaver/commit/ce0b0a08daca538bb3325a3ddf13871283b34d1f))

## [1.0.11](https://github.com/lmatosevic/appweaver/compare/v1.0.10...v1.0.11) (2026-07-04)

### Bug Fixes

* fix abort process unintentional error and remove unused sample html file ([fffd179](https://github.com/lmatosevic/appweaver/commit/fffd179b5e96a35b525fe9d0a95f2dc30d280855))

## [1.0.10](https://github.com/lmatosevic/appweaver/compare/v1.0.9...v1.0.10) (2026-06-22)

### Bug Fixes

* add support for custom HTTP response headers for static files ([35ccf76](https://github.com/lmatosevic/appweaver/commit/35ccf766d09fa125c54265c74d1ccc993643ef0c))

## [1.0.9](https://github.com/lmatosevic/appweaver/compare/v1.0.8...v1.0.9) (2026-06-22)

### Bug Fixes

* keep .gitignore in create-weaver-app default template ([e958741](https://github.com/lmatosevic/appweaver/commit/e958741ab4e0faaa7a23c65aeaadfd27194b4da1))

## [1.0.8](https://github.com/lmatosevic/appweaver/compare/v1.0.7...v1.0.8) (2026-06-22)

### Bug Fixes

* upgrade dependencies in all packages ([a95ce11](https://github.com/lmatosevic/appweaver/commit/a95ce1130f62cc3dbba1e9bb00ff5a5127b8fdc0))

## [1.0.7](https://github.com/lmatosevic/appweaver/compare/v1.0.6...v1.0.7) (2026-06-01)

### Bug Fixes

* update critical fastify JWT package dependency to safe version ([2dfb230](https://github.com/lmatosevic/appweaver/commit/2dfb23027973732edf6464a1cfe7786a90a514a4))

## [1.0.6](https://github.com/lmatosevic/appweaver/compare/v1.0.5...v1.0.6) (2026-05-21)

### Bug Fixes

* update readme to clarify release process ([4cc1a9b](https://github.com/lmatosevic/appweaver/commit/4cc1a9bbb99a2ffdb028f5fd29e9b70cf151062f))

## [1.0.5](https://github.com/lmatosevic/appweaver/compare/v1.0.4...v1.0.5) (2026-05-20)

### Bug Fixes

* update READMEs to include logo, badges, and unified descriptions across packages ([369880e](https://github.com/lmatosevic/appweaver/commit/369880e25410da763528038f19a9147c2deb45ae))

## [1.0.4](https://github.com/lmatosevic/appweaver/compare/v1.0.3...v1.0.4) (2026-05-19)

### Bug Fixes

* update policies to include user context for access control and restrictions, update readme and skills ([a9b7907](https://github.com/lmatosevic/appweaver/commit/a9b79071db26d53ec1d4624a5e0f27c627c6c2fc))
* update READMEs with badges, detailed framework overview, and agent-specific features ([c94f10c](https://github.com/lmatosevic/appweaver/commit/c94f10c0c57ea6dd0060e952bc60cac3324de61c))

## [1.0.3](https://github.com/lmatosevic/appweaver/compare/v1.0.2...v1.0.3) (2026-05-18)

### Bug Fixes

* update license to MIT across all packages ([c3eaac2](https://github.com/lmatosevic/appweaver/commit/c3eaac2bc8e0ef11e57df71279d38b093ac00146))

## [1.0.2](https://github.com/lmatosevic/appweaver/compare/v1.0.1...v1.0.2) (2026-05-18)

### Bug Fixes

* add @semantic-release/github plugin and update release config ([4474719](https://github.com/lmatosevic/appweaver/commit/44747196d5e2b841f2f282ba5160e8e94d102303))

## [1.0.1](https://github.com/lmatosevic/appweaver/compare/v1.0.0...v1.0.1) (2026-05-18)

### Bug Fixes

* return git commit release notes when publishing new version ([0aad358](https://github.com/lmatosevic/appweaver/commit/0aad358407bfb3d090783ef79d9c5993a5152f41))

## 1.0.0 (2026-05-18)

### Features

* add `--project` option for CLI commands to specify TypeScript config files, replace `tsc-alias` with `tsc` alias path handling, use prettier programatically in generate types command, update documentation ([b68896b](https://github.com/lmatosevic/appweaver/commit/b68896b85d8abfc9568d97500861b8e613ff147e))
* add `assertEnvs` utility for environment validation, enhance migration reset with `--force` flag in non-dev environments, and update AGENTS.md documentation ([d4c99e1](https://github.com/lmatosevic/appweaver/commit/d4c99e10ca0272a9fb87f74a8f3b2c32edb2d416))
* add `weaver docs` command to generate OpenAPI specification, update documentation and utilities ([3abab2d](https://github.com/lmatosevic/appweaver/commit/3abab2de387fd00cebfca4459dcfd76b2f16141b))
* add appweaver.json config support ([c163fa3](https://github.com/lmatosevic/appweaver/commit/c163fa34231ef2c1ff4589890de70e3969b482ed))
* add auth user caching, move cache key generation to cache service ([ceb44d8](https://github.com/lmatosevic/appweaver/commit/ceb44d8357a021d045de1d2080a208685f2a3ae2))
* add basic auth plugin, implement common authentication decorator, add cookie support for OAuth2 authentication flow ([21ac24e](https://github.com/lmatosevic/appweaver/commit/21ac24ec96aa83712b1aadc0d521e467ad4be8f4))
* add cache services and config, refactor dependency injection to dynamically create class instances on demand, separate smtp-mailer to json-mailer implementation, update utility types ([983cbab](https://github.com/lmatosevic/appweaver/commit/983cbabec8a8c360bf5b4fda05df7cbb828ce8df))
* add config for specifying additional modules to load models from in core and cli packages ([a96839a](https://github.com/lmatosevic/appweaver/commit/a96839a3dc814552c385dd684251f81831fca703))
* add config json schema file with generic config object property ([0443585](https://github.com/lmatosevic/appweaver/commit/0443585be913ec1b3ea9f231c4cd7b26e911d170))
* add configuration helper functions to enhance access to config values, update schema to support additional properties ([7671ffa](https://github.com/lmatosevic/appweaver/commit/7671ffa2266ddc78c5355b4a155db51b518b88b6))
* add custom OAuth2 plugin for Keycloak integration ([26ba57b](https://github.com/lmatosevic/appweaver/commit/26ba57bb238053977347c7e6a7e9c1dc7a0289f2))
* add database security storage implementation using OneTimeToken model, and support for default-generated scalars in Prisma schema ([22cda33](https://github.com/lmatosevic/appweaver/commit/22cda3354b3d80d2d059b6cdf8055ae321adfd17))
* add debug logging for all major functionalities ([2b91370](https://github.com/lmatosevic/appweaver/commit/2b91370985ee7b245f6bbe259409b83f0a114414))
* add health check common data and default authorization flag, add rate-limit config for allowedList of IPs ([4839471](https://github.com/lmatosevic/appweaver/commit/48394719666c65c142b68c6ae54b36baa4cdd5a1))
* add info route and separate error handler in new file ([c57bbe5](https://github.com/lmatosevic/appweaver/commit/c57bbe5ce574dfb6e0764caa6f7b8c6787e12e92))
* add modular CLI commands and integrate new CMS API resources ([a00b796](https://github.com/lmatosevic/appweaver/commit/a00b7966380d55e474030dc485882c1b7044aa47))
* add permissions management including role-permission relations and authorization checks ([f7bd09b](https://github.com/lmatosevic/appweaver/commit/f7bd09b48f4dcb2ccdac4f82d6fc8520ff729e42))
* add public and protected file access routes ([77c8df7](https://github.com/lmatosevic/appweaver/commit/77c8df7d52e42db1242b60499eabe4368e3fdf19))
* add resource type symbol to each resource component generated using factory functions ([6e91886](https://github.com/lmatosevic/appweaver/commit/6e918861bbb6fee9623d9a61edac380825fce53b))
* add sample cms-api database seed script for setting up identity roles and permissions, update admin config, and enhance random string generation ([98573a1](https://github.com/lmatosevic/appweaver/commit/98573a14e14ca878006ea417ff462e94ae436e40))
* add SecurityStore abstraction and Redis implementation for handling security one-time-tokens ([3b8538c](https://github.com/lmatosevic/appweaver/commit/3b8538c90d55f8b351026637d42b92ffdd1946de))
* add support for environment-specific appweaver.env.json config file ([f9694cf](https://github.com/lmatosevic/appweaver/commit/f9694cfebfdc51f2b6cb4ddfa23a7c1554af25db))
* add testing command and e2e support, update dependencies and configs ([5a10316](https://github.com/lmatosevic/appweaver/commit/5a10316ae2771dddbe8f3f3f1d06797be40d4934))
* add type generation CLI feature and update schema definitions ([eaa4cae](https://github.com/lmatosevic/appweaver/commit/eaa4caebd959c0e365bdad5f266aa558a1fb91e4))
* added fastify static files plugin, implemented schema.json for global config rules ([545734d](https://github.com/lmatosevic/appweaver/commit/545734d747bb4cca049da7fba68f1767ea5b5e11))
* added prisma schema formatting based on the max string length per column, added referential actions to relation config ([7bc31a1](https://github.com/lmatosevic/appweaver/commit/7bc31a16c40bb0198186b5cdd26c97b2fc5be858))
* added resourceAuthService factory, implemented password hashing for auth resource, updated relation schema logic ([fe78b9a](https://github.com/lmatosevic/appweaver/commit/fe78b9aa51d9cb986c3195c77cc07062f946d9e0))
* added swagger schema generation for all imported resource models ([42a8cff](https://github.com/lmatosevic/appweaver/commit/42a8cff807c4e03a681c36494adf8ab51c573b93))
* centralize resource loading and enhance schema and type generation logic using CLI ([410e700](https://github.com/lmatosevic/appweaver/commit/410e700607faa6ff589c268c18b365be5b712b9c))
* create universal createOauth2Plugin function for building oauth2 integrations ([56bdf1f](https://github.com/lmatosevic/appweaver/commit/56bdf1f48b9a1c1cb196917bd6cd28830378099d))
* enhance CLI generate command with configurable paths for resources, types, and schema ([4e3c66d](https://github.com/lmatosevic/appweaver/commit/4e3c66d2346a1524b3cc4b92ac60327f3e319ca2))
* enhance generate command with schema generation and options for selective execution ([df421c4](https://github.com/lmatosevic/appweaver/commit/df421c47fc7e41e9905708068bc03fb76260080c))
* implement account service and routes for email verification, password reset and 2FA authentication flows, refactored API key generation logic, updated auth schema ([1f8ea83](https://github.com/lmatosevic/appweaver/commit/1f8ea83ac27ff4c2721e91da022a76d1c7705228))
* implement api key authentication flow, updated migrations in core and sample projects ([a7b714a](https://github.com/lmatosevic/appweaver/commit/a7b714a3b6f8c77dc515b3bab3a58e5dd9b3a912))
* implement authentication methods chaining if provided headers are available, then auth method must pass ([6f0b9db](https://github.com/lmatosevic/appweaver/commit/6f0b9dbafd0f1f31c4af72967706bb58b14d3a68))
* implement caching service and invalidation strategy using deferred or blocking mode, change error logging ([45c9680](https://github.com/lmatosevic/appweaver/commit/45c96809a39cf9961b4fc2bc184b5b8d66c276a7))
* implement client module for generating types and client source code for using any Appweaver compatible API via OpenAPI specification ([ae0cfbb](https://github.com/lmatosevic/appweaver/commit/ae0cfbb98b2024c36fdd84f4a7dd4162b9d0ef46))
* implement create-weaver-app package, add agents SKILL.md file with boilerplate code and references ([996f1e7](https://github.com/lmatosevic/appweaver/commit/996f1e773a015602f66b6eba10db36607d04960d))
* implement createModel factory function, improve schema definitions across core modules ([0150720](https://github.com/lmatosevic/appweaver/commit/01507200e44e1849e42c2cd4f88c18f102a8f21e))
* implement custom register route function, update sample Dockerfile, rename context structure to resource ([c0e3e84](https://github.com/lmatosevic/appweaver/commit/c0e3e841649f2e4731286ea25194965227b7c983))
* implement full dependency injection using common types for database, queue, redis, memory, storage, scheduler, events. Add in-memory queue implementation. Add jest global setup and teardown scripts, and fixed test client path resolving ([9a846ea](https://github.com/lmatosevic/appweaver/commit/9a846eaa127c789e4180c805101c1b5983f807a9))
* implement OAuth2 authentication flow for Facebook, refactored JWT functions, updated app config default values ([9a6d391](https://github.com/lmatosevic/appweaver/commit/9a6d3915344bbcaedb8ead6748d4a1c4b4d20be1))
* implement OAuth2 Google authentication flow ([6bd1671](https://github.com/lmatosevic/appweaver/commit/6bd1671041f5cb16ef642b8ca063b083d7cc697b))
* implement reCAPTCHA decorator and verification logic, add headers and onRequest hooks to attach reCAPTCHA verification on resource and custom routes ([1c2a17c](https://github.com/lmatosevic/appweaver/commit/1c2a17c9bd919835b7326928ff1dbb76d565d5db))
* implement registerModel functionality with separation of schemas and swagger feature, added bullmq test mocks ([8d65d8e](https://github.com/lmatosevic/appweaver/commit/8d65d8eb4d6edf59cab75a62a76b8f3904fd0b85))
* implement registerPlugin function for extending base application functions, intercepting requests and other Fastify supported hooks and actions ([59b69b1](https://github.com/lmatosevic/appweaver/commit/59b69b12d9ae907d9b31e8ebc6605a9186606709))
* implement seeder functionality using new updated seed cli command and database persistence of performed seed actions ([7a35a61](https://github.com/lmatosevic/appweaver/commit/7a35a617f8ae58f19e73c970b36c1db720b34a81))
* implement support for scanning and loading modules from any application directory structures, restructure config variables and utility functions ([8fafc6a](https://github.com/lmatosevic/appweaver/commit/8fafc6a6dab7698edc2cbfc3d2bf7a9b88c2ecb2))
* implemented all core features and configured minimal viable sample project ([370ff6b](https://github.com/lmatosevic/appweaver/commit/370ff6b3b06719be82bbf80bb7885618a2fdccd2))
* implemented autoLoading of features and plugins during application start, added scheduler usage example in sample project ([92a9f8f](https://github.com/lmatosevic/appweaver/commit/92a9f8f805f2d5a4e3602f2e288d2b38162c7009))
* implemented cache methods with in-memory cache entry metadata ([3304967](https://github.com/lmatosevic/appweaver/commit/330496743d586c310b0efbd44018336fc01a4ac4))
* implemented caching hooks and decorator to enable caching of responses for any route based on config ([f122294](https://github.com/lmatosevic/appweaver/commit/f12229485381ff24c29be4bcf9c1390673a49e2c))
* implemented Fastify web server with all modules ([3993e0f](https://github.com/lmatosevic/appweaver/commit/3993e0faf67d37550198808b5e39fdea0cc1712c))
* implemented full support for resource model creation, updated generate cli with types generation, refactored core and common packages, updated sample cms api models, removed unused types and schemas ([48da128](https://github.com/lmatosevic/appweaver/commit/48da128fbe54929bb588fe09358fec37a6c0f9db))
* implemented health check module, upgraded context and dependency injection logic ([f668354](https://github.com/lmatosevic/appweaver/commit/f668354c10e4b54b631e0cfe108589a8c0749e18))
* implemented Prisma schema generation for files, identity ownership and regular relations, added new config for Prisma client output path ([10c214f](https://github.com/lmatosevic/appweaver/commit/10c214fb98c4053328983cd18030087d13f4accd))
* implemented Prisma schema generation for id, scalars, audit and indexes, refactored model types ([871754a](https://github.com/lmatosevic/appweaver/commit/871754ad08c30998adabf8e00f4d2cd1fbe11b7c))
* implemented Prisma support and Database class for accessing Prisma client and control methods ([ac7fb81](https://github.com/lmatosevic/appweaver/commit/ac7fb811d03be2410b98114887e459cea75b9e82))
* implemented redis, queue, and mailer modules, added utility functions documentation ([4582ca9](https://github.com/lmatosevic/appweaver/commit/4582ca9a6ec7868d355130c3514308072e8f83d8))
* implemented resource loading utility functions for loading models, services, routes and policies from project directory, regenerated migrations and prisma schema for sample project ([ab9b3e4](https://github.com/lmatosevic/appweaver/commit/ab9b3e4ab7ceae2403415ef585001b11de88a57e))
* initial project structure ([285bed4](https://github.com/lmatosevic/appweaver/commit/285bed47d8d83b29969a7af2725f72bd02a0d0e9))
* introduce dependency injection utilities, update resource and context handling to support definitions ([0dcadc2](https://github.com/lmatosevic/appweaver/commit/0dcadc2add6753af45a3eedbec99bf06d30a14b8))
* refactor model and schema generation to remove unused type references, unify relation handling, simplify file schema building, and introduce reusable schema extraction logic ([736debe](https://github.com/lmatosevic/appweaver/commit/736debea83f37fcb5a2d5be3944e60ea4b679e47))
* refactor resource and schema handling, introduce data sanitization, virtual field projection, and schema property extraction ([0f5f4c0](https://github.com/lmatosevic/appweaver/commit/0f5f4c05a4468dc2191a8b8c2ec08871c73c2a13))
* remove `tsconfig-paths`, migrate seeders from `ts-node` to `node`, update Prisma client handling and schema generation logic, and refactor path utilities ([4d3668a](https://github.com/lmatosevic/appweaver/commit/4d3668ad7d558ec812e565de01b5e0d176fd16dc))
* rename sample project to cms-api and add quiet flag to dotenv config loader ([6482f8c](https://github.com/lmatosevic/appweaver/commit/6482f8c370be7ab431949bdaf54f99591c23ef68))
* reorganize and modularize errors, schemas, and related imports ([f1b177f](https://github.com/lmatosevic/appweaver/commit/f1b177fc0f9383177a15766ad956eeb7b9da27be))
* replace custom service, policy, and route implementations with factory methods for standardization ([5c706ba](https://github.com/lmatosevic/appweaver/commit/5c706bafafb6d7f6fd71a918c2f7b3fcce1dd949))
* replace resource loading with model-based architecture and improve type/schema generation ([a5ff473](https://github.com/lmatosevic/appweaver/commit/a5ff473bc1fd0136e18b99422ab159bc980d3b83))
* restructured security module by removing Identity schema and exposing createAuthModel factory method, updated migrations and models, implemented relation inclusion logic ([400ca4d](https://github.com/lmatosevic/appweaver/commit/400ca4dfd14ed2ec3e7f32d10bf24433369555ae))
* standardize model and type definitions across core and common packages ([78f8aff](https://github.com/lmatosevic/appweaver/commit/78f8aff3cf7d1734455fc957e311e9442953c750))
* switch to full dependency injection for core services, fix circular references, separate application from server creation ([465bce5](https://github.com/lmatosevic/appweaver/commit/465bce5608ac0b5fe1b3e7eaf5f6c3ac50fe3ec0))
* switch to new prisma-client, add generated Prisma client to git, update schema generation logic using clientPath and dynamic database type detection, remove uuid library, fix eslint config errors ([1dd5157](https://github.com/lmatosevic/appweaver/commit/1dd5157015fde8eaa796d0e3d658aac815f954d8))
* unify and extend authentication context with authSource, authType, and scoped access logic ([87bf76b](https://github.com/lmatosevic/appweaver/commit/87bf76bf4d3dff1a7a8ab50336873e770e37c5ac))
* update start script with seed role and Dockerfile with new database directory and config files ([d1da740](https://github.com/lmatosevic/appweaver/commit/d1da74017e5677af302941e0f9ece88c94e46d65))

### Bug Fixes

* add --noTypes option for client generation without TypeScript types ([0f318ff](https://github.com/lmatosevic/appweaver/commit/0f318ffcee4102d5c11504b0a0dc5cbbe4d62b1e))
* add .npmignore files for all packages ([a57ceb9](https://github.com/lmatosevic/appweaver/commit/a57ceb92d494f09f5f1aefb129f61814ee5a94ff))
* add `--fixWarnings` option to seeder, improve warning handling and checksum fixes ([08c6200](https://github.com/lmatosevic/appweaver/commit/08c620098f7219e17d6cdc5d2e16061f0622f796))
* add `CACHE_MAX_SIZE_BYTES` support, improve cache eviction logic and update defaults ([60d50e0](https://github.com/lmatosevic/appweaver/commit/60d50e0600951ddd6733cb1d72d254236e8d0d3b))
* add `valueSizeBytes` method to memory adapters, unify eviction API, and improve cache metadata handling ([c9c16f6](https://github.com/lmatosevic/appweaver/commit/c9c16f647856560613087ff721c1ad7bec25aebe))
* add AI agent support and adjust skill file handling in create-weaver-app ([5e8a46a](https://github.com/lmatosevic/appweaver/commit/5e8a46ae67020ecbc703d92022fb0968a182719a))
* add apiKey types and schema back to core package, recreate migrations and schema, add .env.example file with apiKey enabled ([49449fe](https://github.com/lmatosevic/appweaver/commit/49449fec577dd1433eb62a7f0288b563e3056039))
* add auto-start option for createApp function ([d9f69fe](https://github.com/lmatosevic/appweaver/commit/d9f69fe469643f721d3ed3bc5f91fa9d1ef909a6))
* add autodetection of database type in case of not provided type via config ([8e232d2](https://github.com/lmatosevic/appweaver/commit/8e232d27194c904a2cb6d65a208022c91e9e0725))
* add Bun specific ESLint configuration template ([6f1ec46](https://github.com/lmatosevic/appweaver/commit/6f1ec460f7cbd310b395a95b473abf9c8f4532a5))
* add check if user has been authenticated with at least one method for specific route ([f6a93c9](https://github.com/lmatosevic/appweaver/commit/f6a93c9da32ff8c887754176b8085311cb2bb754))
* add conditional createBy relation setting on resource create or update ([20fc6e3](https://github.com/lmatosevic/appweaver/commit/20fc6e3f3f2f0f4173cabed0ae3c4a9e69c996cc))
* add conditional export for ApiKey resources, remove ApiKey model and types from core module ([f06f0e3](https://github.com/lmatosevic/appweaver/commit/f06f0e3a9ef17c1e7d1549f3598f82066c6072ed))
* add config for enabling or disabling server request logging ([82e6fef](https://github.com/lmatosevic/appweaver/commit/82e6fef19fa00b1db3d9464cec8e1de01c057f71))
* add config for git release notes ([df2fa6a](https://github.com/lmatosevic/appweaver/commit/df2fa6a7e83f8375004d56ab6e6c2f3aab722961))
* add coverage support, refactor rimraf usage, and enhance default Bun template configurations ([20135ad](https://github.com/lmatosevic/appweaver/commit/20135ad97c4c4f29cadd5a498c69c30113b7bc34))
* add create-weaer-app default .env and dev config ([4cf4bd6](https://github.com/lmatosevic/appweaver/commit/4cf4bd62e1ec70d0998d70b2b1f88f6071b72051))
* add create-weaver-app database validation parameter ([883924b](https://github.com/lmatosevic/appweaver/commit/883924b64a74ef5415f0c7958d6c1241dda20e55))
* add data object in case of client error and re-exported ClientError from generated client file ([9f7c777](https://github.com/lmatosevic/appweaver/commit/9f7c777229e271e82125c09b45d5cdab56a42640))
* add default generator and DB expression support for scalar fields, update types, and fix schema generation bugs ([0ebcb1c](https://github.com/lmatosevic/appweaver/commit/0ebcb1c811675e8c1dc79fa4c8a303eeec12d1fa))
* add expiresIn property to account 2FA responses ([ca8e7e6](https://github.com/lmatosevic/appweaver/commit/ca8e7e63402b9afaa1c177f7468707a8388e9bb3))
* add FileDataResponse methods for transforming file stream to buffer, blob, text or base64 contents ([7ed4539](https://github.com/lmatosevic/appweaver/commit/7ed45390af5cefde45d66a36f5bf30d9fead5b7b))
* add fix for some terminals line breaking on bun watch process ([dcaf0b5](https://github.com/lmatosevic/appweaver/commit/dcaf0b5afd39e2aa57f4a8097396f9ab29280225))
* add generate client only option and refactor client generation code ([c3e2de1](https://github.com/lmatosevic/appweaver/commit/c3e2de1d36206090f55204a399fa2f9e54e3fc1a))
* add health check cache config property and route caching with 3 sec default ([d31f867](https://github.com/lmatosevic/appweaver/commit/d31f86714d3c88716a4d8b8292155a59c59506ef))
* add host and port configuration options to create-weaver-app and update templates to support server binding, dynamically define APP_HOSTNAME if not already configured ([f5e0945](https://github.com/lmatosevic/appweaver/commit/f5e0945ebc189548ab344516329e6f42471f2903))
* add hostname validation for create-weaver-app ([a51b779](https://github.com/lmatosevic/appweaver/commit/a51b779d1dda6423b6fa3b9b9466d69b5bfca574))
* add in-memory redis implementation for e2e test env ([f8b1b04](https://github.com/lmatosevic/appweaver/commit/f8b1b04f2107a1e07a5dfa019b76bd324dd5bd4b))
* add index for features dir ([1549550](https://github.com/lmatosevic/appweaver/commit/1549550cc9e7695bf610b774aad263a93feb0a64))
* add initial ResourceService type ([969cf30](https://github.com/lmatosevic/appweaver/commit/969cf30fe360e85c376085d31e3e7b168f4df1ce))
* add maintainers section to all packages ([f0cf20e](https://github.com/lmatosevic/appweaver/commit/f0cf20efda06c35c8e56229b0115a66e016f1c45))
* add missing fastify auth dependency ([7f24997](https://github.com/lmatosevic/appweaver/commit/7f24997cc0c8d6e7594bceab108900fde500145d))
* add new agents support (kiro and pi) in create-weaver-app, document `weaver update` command, and update skill guidelines with cli.md file ([42cd8ee](https://github.com/lmatosevic/appweaver/commit/42cd8ee8e33f4e72f6a013b8ebfcbce5e0e4ae7b))
* add new autoStartServer createApp flag for disabling seb server autoStart ([1e7dee2](https://github.com/lmatosevic/appweaver/commit/1e7dee2af0df0c1bc199cf629a3df553a5db0b74))
* add new database client support for mssql adapter ([68a0a74](https://github.com/lmatosevic/appweaver/commit/68a0a7408c249fbe2df901c95f8d5884e45e8e9e))
* add new migration reset command, add creating binary shims post-packages build ([71ff5ea](https://github.com/lmatosevic/appweaver/commit/71ff5ea03ae3ab33467e1e33bc5b0eb8e6ff852c))
* add override option for factory functions ([f9b7f66](https://github.com/lmatosevic/appweaver/commit/f9b7f668ea17064a394461c8ef94ec245e553067))
* add peer dependencies requirement for core and cli packages ([7a22b92](https://github.com/lmatosevic/appweaver/commit/7a22b9284991a0678d25cb7e885498cf6b8e972d))
* add resource id argument to client uploadFiles and deleteFiles methods, add cache invalidation on those actions, add virtual file url property to API responses ([6714c88](https://github.com/lmatosevic/appweaver/commit/6714c889090d681120715c82d50edbd21167ad53))
* add resource path patterns resolving based on the baseDir, add new resource pattern configs for service, policy and route ([8769745](https://github.com/lmatosevic/appweaver/commit/87697459fa61388ae871c7b3f39b347de25ea077))
* add runtime support for Bun, update create-weaver-app runtime-specific files, fix security schema missing AuthUser reference ([a76a646](https://github.com/lmatosevic/appweaver/commit/a76a6466ae22ca279e380b5c16983386b4064227))
* add seeder db disconnect when cli command ends ([a838778](https://github.com/lmatosevic/appweaver/commit/a83877873dd03276cd44eebe2a90c66864a7d877))
* add seeder warning messages, update cli log messages ([368135a](https://github.com/lmatosevic/appweaver/commit/368135a8add3e8f6650297998164678246e33b2f))
* add skipInstall flag in create-weaver-app command ([48b5d9d](https://github.com/lmatosevic/appweaver/commit/48b5d9d3c9b11c2ec942735dff201ee19d80ac49))
* add sleep before starting bun watcher process ([68616d9](https://github.com/lmatosevic/appweaver/commit/68616d9b47f4d1de5118f08e098a278e90a76c4a))
* add sort by title for OpenAPI schemas ([7c57d32](https://github.com/lmatosevic/appweaver/commit/7c57d3255aee318b02a705fa4d87c6accab776b6))
* add support for JWT private and public RSA256 keys for token encryption ([37529bc](https://github.com/lmatosevic/appweaver/commit/37529bc72be02fbbf4f7b2454a5167fa3a093fd1))
* add support for using extra variables defined in config files ([cf753f1](https://github.com/lmatosevic/appweaver/commit/cf753f10e702143ad1c0ed01723f829bfca31d6f))
* add support for verbose and quiet mode, update CLI and testing commands ([2f10bd3](https://github.com/lmatosevic/appweaver/commit/2f10bd3ef0878f874d5835a9ab564c07e2040b9e))
* add test database variable in default template ([b395eb1](https://github.com/lmatosevic/appweaver/commit/b395eb1b495b173dbd7d2bada457f9337e8f9b72))
* add textToBytes utility function and used for all maxSize config values ([10bd83c](https://github.com/lmatosevic/appweaver/commit/10bd83c9b02f06e5877a33aae8ae9a5b43207a38))
* add TSDocs for common types, enhance factory functions typing with generics, and improve type safety across services ([db92242](https://github.com/lmatosevic/appweaver/commit/db92242e7b5f639d2768b51cbab70ec882003cf5))
* add weaver update command, add stricter guidelines in skill file, add process exit codes in all cli commands ([cc66f93](https://github.com/lmatosevic/appweaver/commit/cc66f936bca3356809d0eefdb9dec4c377edd49c))
* added virtual default value undefined check ([97ab665](https://github.com/lmatosevic/appweaver/commit/97ab665d132519a33bf9fe6f99c391aedde8dbbd))
* adjust cache settings, add `maxItems`, and lower `evictionGracePeriod` default ([95888cd](https://github.com/lmatosevic/appweaver/commit/95888cd02f41f93e1ec228732a96df2bed07ee32))
* allow both absolute and relative paths for the static files directory ([641b1a0](https://github.com/lmatosevic/appweaver/commit/641b1a0c625c64e6fd92a979fb688e9216330894))
* change default error code in runProcess on system error to from 1 to 99 ([0165ba2](https://github.com/lmatosevic/appweaver/commit/0165ba291ae77a256d8ae7a078d9908ac3b05254))
* change default port to 5000 and fix infinite error on application stop ([0b9389d](https://github.com/lmatosevic/appweaver/commit/0b9389d5bb8d3aa7c28fea8fe5bd09054cfc511f))
* change resources module import order ([03c7039](https://github.com/lmatosevic/appweaver/commit/03c7039a4ea76318c6d07395695096065a7aa4d2))
* change sample CMS API default database name ([6e522ac](https://github.com/lmatosevic/appweaver/commit/6e522ac3d73c77009d291c8b69f59857f6273060))
* clean up legacy changelog sections, update skill configuration file, update config comments and default values ([7cb12b7](https://github.com/lmatosevic/appweaver/commit/7cb12b74dde01f43f71ee2a82d8b4f3ca5baf653))
* conditionally register Swagger UI and update dependencies ([a4dfb1c](https://github.com/lmatosevic/appweaver/commit/a4dfb1c8d5292b2c50d6a63b5d62fd50286d356b))
* correct formatting in output comments in `generate-db-schema.ts` ([b6633b3](https://github.com/lmatosevic/appweaver/commit/b6633b33ede7d5838b044a52258eeb604879dffd))
* disabled logging during CLI command execution ([91062e9](https://github.com/lmatosevic/appweaver/commit/91062e9d54bb5099e2d9e45eeed5e544074681a8))
* do not register caching plugin if CACHE_ENABLED is false ([bdbdaab](https://github.com/lmatosevic/appweaver/commit/bdbdaaba03d05599453b82c671e27b512e068d1e))
* downgrade ioredis version to match bullmq required version ([b605d6e](https://github.com/lmatosevic/appweaver/commit/b605d6e5fe5999fcf28ba05d0c9bba605b8919ee))
* enhance Bun runtime support, extend CLI and templates, and update SKILL.md ([cabe9b8](https://github.com/lmatosevic/appweaver/commit/cabe9b84de4abb3f6736ec7c9515016acaafedc5))
* enhance TypeScript runtime detection, add Seeders TypeScript support, and add config schema comments ([e810012](https://github.com/lmatosevic/appweaver/commit/e81001215dba2b80d00a6c51326d3f2d41752c46))
* expose module clients base paths and add support for refresh token auto apply, update client skills file ([6eecf65](https://github.com/lmatosevic/appweaver/commit/6eecf65724c63900f334229f7694197dc243027d))
* extend health check configuration, add pick/omit instances support, update skill mailer referenced document ([2c8669a](https://github.com/lmatosevic/appweaver/commit/2c8669a9ec3bb0ae24cb2368b8eda7fcf5842620))
* extend supported APP_ENV values in schema and config to support custom env types ([867d8e7](https://github.com/lmatosevic/appweaver/commit/867d8e7e4e96f57c1609c4b3a0ff822dbb5bb56a))
* extract path patters for loading resources from to createApp param ([080c43c](https://github.com/lmatosevic/appweaver/commit/080c43cb5a2f6c6be9d1b4aeb400cd10a66bc271))
* fix `--project` option for CLI commands to allow optional paths and update default values ([2e6cbb6](https://github.com/lmatosevic/appweaver/commit/2e6cbb6b67d09e2c303f802c830fc64a55dd5291))
* fix application stopped message order ([5eab432](https://github.com/lmatosevic/appweaver/commit/5eab432dc9e7abae9dd55d6434d489d957594614))
* fix bun check command ([ceffed2](https://github.com/lmatosevic/appweaver/commit/ceffed2ae5a02ce61d2bbf4ec33f4f020e736be6))
* fix client form data file upload, add file URL mapping on upload and delete endpoints ([d918aa0](https://github.com/lmatosevic/appweaver/commit/d918aa01acaf07f51f4b980de0e9383bc9b0db0d))
* fix create-weaver-app default host IP error ([a0aa5f2](https://github.com/lmatosevic/appweaver/commit/a0aa5f29949cd79f7580bd13aac0d09c5fa6a674))
* fix create-weaver-app templates ([baf52dc](https://github.com/lmatosevic/appweaver/commit/baf52dce833f9193ec86a3fd9118c0b725e71fdf))
* fix default template formatting rules ([00ed8e3](https://github.com/lmatosevic/appweaver/commit/00ed8e373efdb33671829ee449ef9a5f153e1f86))
* fix generate and testing commands with source dir path prefix ([ab1c5bc](https://github.com/lmatosevic/appweaver/commit/ab1c5bcf4a63895899098693cc9e5ab71ecd7961))
* fix hanging seeder process, add database events logging config, improve randomString function, update default cwa seeder template ([eb4261e](https://github.com/lmatosevic/appweaver/commit/eb4261e479dd120466fe37ebdebc2cd1827a4c1d))
* fix lifecycle tag mapping for infrastructure services, separate lifecycle init and destroy service invocation to LifecycleManager abstract class, fix error handling during seeder execution, add loading of all providers before seeder starts ([a2dc568](https://github.com/lmatosevic/appweaver/commit/a2dc568472f9b16202393aa47345489b4fe2d0b8))
* fix prisma libsql client loading ([3063454](https://github.com/lmatosevic/appweaver/commit/3063454311a534026f4b29335782b47fcac1f330))
* fix process already aborted case ([9706be7](https://github.com/lmatosevic/appweaver/commit/9706be73009e23e28e14d67d0c5f1d5a082509b3))
* fix resource and model loader non-deterministic model ordering, regenerated schemas and types ([7f7947f](https://github.com/lmatosevic/appweaver/commit/7f7947f57b04936c8eeda877764d1a1e1370fff7))
* fix weaver cli command collisions and naming convention ([ff146db](https://github.com/lmatosevic/appweaver/commit/ff146db411ce95dc2fa12715ea2795ac83f68246))
* fixed check definition existence logic ([63169d2](https://github.com/lmatosevic/appweaver/commit/63169d20a41f40448cf0168b6d1dc0f1a4f78ca9))
* fixed linter errors ([1f06cd8](https://github.com/lmatosevic/appweaver/commit/1f06cd8a03bdc35c3270eee2d680c788e40d3c02))
* fixed packages reference between sample and core projects ([7c4d528](https://github.com/lmatosevic/appweaver/commit/7c4d528c1aee03db38e4afd28f2998cb66812c4c))
* fixed security JWT scope access check function ([0bf35b6](https://github.com/lmatosevic/appweaver/commit/0bf35b6d173eefb7ebc6a7d7ea14ca87c8ac4eff))
* handle existing directory during project initialization in create-weaver-app ([1b9950b](https://github.com/lmatosevic/appweaver/commit/1b9950b6fcc5a86899f5ffb5c46dc445fbb25373))
* implement Angular framework client support, refactor BaseClient to support both Observable and Promise-based HTTP responses ([2c582ce](https://github.com/lmatosevic/appweaver/commit/2c582ce8088cf541b34e151b4af345f000346ede))
* improve e2e setup/teardown handling and add test reports directory creation ([7d8e59a](https://github.com/lmatosevic/appweaver/commit/7d8e59aa17207586ea6bbce42487022261ac003b))
* improve error handling in authentication decorators, add global fatal error handlers, restructure API key model, service and policy functions ([85fab1c](https://github.com/lmatosevic/appweaver/commit/85fab1c5682cba65320a312e753801f5be35b5e9))
* improve file name generation logic and enhance storage path handling ([50d6514](https://github.com/lmatosevic/appweaver/commit/50d651413c40749eb0dca66097b1e7dcf831e1e6))
* improve process handling with tree-kill command, TypeScript runtime detection for Bun only, add test config to default create-weaver-app template ([fc77647](https://github.com/lmatosevic/appweaver/commit/fc776478943d892e419d3e622bf25de9c691863d))
* improve type safety in Angular client generator by adding specific typings for headers and response ([782cd1c](https://github.com/lmatosevic/appweaver/commit/782cd1cf48b8b51109fa95c94f020f6ee1130673))
* improve TypeScript node watch logic in CLI, remove toSchemaReference util function, refactor resource routes/schema handling ([313497a](https://github.com/lmatosevic/appweaver/commit/313497a75e17a31d1fc1c0b751d686d637f062c5))
* increase cache `evictionGracePeriod` default to 3000 ms and update related configs ([d674298](https://github.com/lmatosevic/appweaver/commit/d674298fef379882a29d1b0bc19f068640ea428c))
* make `createdAt` and `updatedAt` fields optional, skip default sort by `createdAt` if disabled in resource config ([dd89600](https://github.com/lmatosevic/appweaver/commit/dd896005a9b7dc5c73cd6edc50e3e3d0d5d42d73))
* move @appweaver/cli to production dependencies ([9038b5f](https://github.com/lmatosevic/appweaver/commit/9038b5fa6c976e7ae94fc006ca361c8180e5021c))
* move auth enums to common package ([667276f](https://github.com/lmatosevic/appweaver/commit/667276f28214ac5be7ebaa45fddd7ae9bb024f86))
* move cache get and set logic to CacheService, add request context flag for cached response ([150fd95](https://github.com/lmatosevic/appweaver/commit/150fd950cb0ef44ea1a07f877b529da1f0fe5046))
* optimized cache eviction strategies (LRU, LFU, FIFO) and integrate with core cache module ([b1c3739](https://github.com/lmatosevic/appweaver/commit/b1c3739c52a260e86dd36ae52dd1e6379a0262ca))
* refactor Bun runtime detection and cleanup unused build functionality ([ba399ae](https://github.com/lmatosevic/appweaver/commit/ba399aee74e08c23a01b021a45ba24e1c55eedfc))
* refactor file URL generation by introducing `buildFileUrl` helper method ([98097e7](https://github.com/lmatosevic/appweaver/commit/98097e7553268f8c8e64c8ad8150d1dfeaa6fbc9))
* refactor file URL generation by introducing `buildFileUrl` helper method ([dfb30c6](https://github.com/lmatosevic/appweaver/commit/dfb30c6f8a95ec08542d2ed1f3a25987b5c2e0f4))
* refactor queue manager and enable redis as rate limiter store ([97f1a7e](https://github.com/lmatosevic/appweaver/commit/97f1a7e877f0dc639869b5163ebf9fc670ce7980))
* refactor route type definitions and enhance SKILL.md documentation with scaffolding, DI, and resource creation examples ([813fb98](https://github.com/lmatosevic/appweaver/commit/813fb98c0184d3d9e1c18e77a099eccc36102b2a))
* refactor schema to use references for all routes, add storage files route prefix config, add OpenAPI schema pruning for unused references ([f35f0a6](https://github.com/lmatosevic/appweaver/commit/f35f0a6b561e7b2f7aed0903e3d551e1ff6c613f))
* refactor update skill logic and streamline skill and guidelines updates ([6eb36d1](https://github.com/lmatosevic/appweaver/commit/6eb36d1406df2ca9973c91b2cdb96e2b75cd1654))
* remove files property from package.js before publishing ([0ef07a0](https://github.com/lmatosevic/appweaver/commit/0ef07a0e4847274d9f2496b61d8b4233b8ddfa55))
* remove separate bun types installation ([701a16e](https://github.com/lmatosevic/appweaver/commit/701a16e39773349f286f406b1f59909e872734c6))
* remove short flag options for create-weaver-app port, host and database to avoid collisions ([8a3923b](https://github.com/lmatosevic/appweaver/commit/8a3923b3003fe0a91effd34211d4e076a76f2494))
* remove unnecessary core package peerDependencies, add seeder and user resource to default template, update SKILL.md file ([d07aed8](https://github.com/lmatosevic/appweaver/commit/d07aed8655adc58126488ccc9568ca2307750cc3))
* rename OAuth2 redirectToUrl query param, fix error when removing empty key list from cache ([f640fcf](https://github.com/lmatosevic/appweaver/commit/f640fcfa569fca7e69c6723eec0422f0fb522b4a))
* replace "examples" with "example" across schema definitions for OpenAPI consistency ([cc05a18](https://github.com/lmatosevic/appweaver/commit/cc05a1809d49ca8ddf9822af1ce681edb38af672))
* replace `weaver docs` with `weaver spec` command, add YAML format support, update documentation ([802e5eb](https://github.com/lmatosevic/appweaver/commit/802e5eb1c8f3984cea9715e37a6e3a5d26022cb5))
* replace rimraf dependency with internal rimrafPath utility, refactor TypeScript entrypoint checks, and update project build/start configurations ([6021bd8](https://github.com/lmatosevic/appweaver/commit/6021bd8b1971200a11693e1322052796c6d7e99a))
* replace SKILL.md with GUIDELINES.md in generated project, update reference handling in `create-weaver-app` and `weaver update` commands ([6d8ab94](https://github.com/lmatosevic/appweaver/commit/6d8ab94a8e88fbd2594bd969bd4ae2d4711f26ac))
* restructure auth schema and configs ([55fa5f3](https://github.com/lmatosevic/appweaver/commit/55fa5f34c8c932a44a66d65c7ef7eb1e030448e0))
* restructure packages dependencies, change bun template linker to isolated, update default template package.json templates, update skill documents ([cb73983](https://github.com/lmatosevic/appweaver/commit/cb73983396f1b3352ed9e4512cb340d902e20c9c))
* restructured types and utility functions from Core to Common module ([601ac99](https://github.com/lmatosevic/appweaver/commit/601ac99ef79b7d325044582d3fb9bf3ce0e613ba))
* return health check response in case of 503 error ([bbe2d03](https://github.com/lmatosevic/appweaver/commit/bbe2d03e414979e5afc796239d097bc732d3ffff))
* revert ioredis to bullmq compatible version ([e694df0](https://github.com/lmatosevic/appweaver/commit/e694df02510e6e8a51947c22e459df2f00b6611f))
* separate build project command to a new function ([02b7cdb](https://github.com/lmatosevic/appweaver/commit/02b7cdb5af1e1de4f123f8936efd575ce5837060))
* separate dev and test database URL building in create-weaver-app ([193daa1](https://github.com/lmatosevic/appweaver/commit/193daa1aec740404d5a6f06517c8840320471902))
* shorten error message for basic auth ([1054fa6](https://github.com/lmatosevic/appweaver/commit/1054fa676de5eaee13220e55863d7e936f23c795))
* simplified application starting ([cb593cf](https://github.com/lmatosevic/appweaver/commit/cb593cff360b1eaa2792dd70287d6c5702e7e3be))
* simplified identity reference in auth schema ([0966bf1](https://github.com/lmatosevic/appweaver/commit/0966bf13ba54a1b69c79b53b527305840992fe2d))
* simplify file path handling in files-client by replacing wildcard path with direct fileName variable ([5a989f8](https://github.com/lmatosevic/appweaver/commit/5a989f820d1093cff39ddc8f2b5eb4b39a7cfc9d))
* simplify OAuth2 handler and schema ([a17bae1](https://github.com/lmatosevic/appweaver/commit/a17bae1357a4eb9b163d1818c9a1de6f24f0888d))
* skip copying GUIDELINES.md file in agent skill directory ([d319b0c](https://github.com/lmatosevic/appweaver/commit/d319b0c1cdfe763c83f821b8825f93fc1dae158d))
* standardize AuthType enum and update schemas to use consistent auth type mapping per route ([bcdd748](https://github.com/lmatosevic/appweaver/commit/bcdd748e92bdece18c4b5c82eb240e08bf5eecff))
* switch to caching preHandler hook instead of decorator, add return statement for all async route handlers ([6e565e1](https://github.com/lmatosevic/appweaver/commit/6e565e1958532b57ad7d9e2278c55798c4627bfa))
* update AI guidelines and skill files for resource relations usage ([d245a2f](https://github.com/lmatosevic/appweaver/commit/d245a2fd017e62c9d42e5a6579ab84f17a8481e6))
* update application module loading with optional and required options, removed module dependency checks ([9172781](https://github.com/lmatosevic/appweaver/commit/91727815427d10b6123229576a84d1ba2290775f))
* update caching register logic ([f91c2ff](https://github.com/lmatosevic/appweaver/commit/f91c2ff23e1eb51b70acfe420bb2c2b10954f96a))
* update cli module dependencies ([7ee96d9](https://github.com/lmatosevic/appweaver/commit/7ee96d99023cf50edcd61c51051cfacd516fb6da))
* update cli start command to point to correct main.js in dist folder ([f4e410b](https://github.com/lmatosevic/appweaver/commit/f4e410bac4b9aefab9946748ca9f30f8e70015f8))
* update core dev dependencies ([447f5b7](https://github.com/lmatosevic/appweaver/commit/447f5b78195eec4f211084ba7bd79ff2f479628e))
* update core package version for ioredis, nodemailer, and bullmq ([b6eb316](https://github.com/lmatosevic/appweaver/commit/b6eb31627e09194578846ca74a06cf87aa7e3fa0))
* update core peer dependencies for ioredis, nodemailer, and bullmq ([10daef6](https://github.com/lmatosevic/appweaver/commit/10daef6ae0563137d6a519a3087bad1ba73697e8))
* update create-weaver-app log messages with real app name ([6643c39](https://github.com/lmatosevic/appweaver/commit/6643c391b964a7acd5bd2ae2e33180fa6dc0f6aa))
* update database client loading from one of configured prisma adapters ([6e4ee8d](https://github.com/lmatosevic/appweaver/commit/6e4ee8dc6c1826a57c62bca59c3b478db1c84056))
* update default value writing in generated schema ([6276257](https://github.com/lmatosevic/appweaver/commit/6276257a664fb01da1a0860470cd8ac993b69af2))
* update description for project config CLI options ([6833204](https://github.com/lmatosevic/appweaver/commit/6833204d3c80dd5671dfed3ca53b035a7bfff548))
* update fetch and base client error handling ([9504e78](https://github.com/lmatosevic/appweaver/commit/9504e789fbd199bd375d7091fa0da61671a5f492))
* update jest config, add scanPath config, add test for sample project ([e2dac64](https://github.com/lmatosevic/appweaver/commit/e2dac64fd887989a7ed5719ccd362c9a5daffeb3))
* update npm project registry and update build tools, added semantic-release tool ([07b0cb7](https://github.com/lmatosevic/appweaver/commit/07b0cb7b828d993f2688fcbc7ada72488410532e))
* update packages dependencies to each other, added postrelease script ([86265db](https://github.com/lmatosevic/appweaver/commit/86265db488dcb2ed8056112aa52b374de0e0ce51))
* update Prisma version to 7.8.0 ([52a2645](https://github.com/lmatosevic/appweaver/commit/52a2645c93a4b5bec839c20fbcb2e9447f6c6ce3))
* update Prisma versions, add <srcPath> variable placeholder for path variables, fix generate types and load models cli functions, rename resource route to routeS variable, update skill files ([08563ad](https://github.com/lmatosevic/appweaver/commit/08563ad4bfae381d6245a38d7a7afa83f31e2925))
* update release process ([43f9ffd](https://github.com/lmatosevic/appweaver/commit/43f9ffd493512addd5883c383b2b89c8e0ce3898))
* update rimraf util function with retry logic ([134cfbb](https://github.com/lmatosevic/appweaver/commit/134cfbbdc504ab750de2c2d492de4348d3bf77b3))
* update schema example for date-time format to use static ISO string ([0b94204](https://github.com/lmatosevic/appweaver/commit/0b942044031d4bcbfe8ceac1cb04062a74faf934))
* update Service type to allow flexible textSearch definition ([917e653](https://github.com/lmatosevic/appweaver/commit/917e653566090724d217dd7afa75d34142cf5f7a))
* update skill documentation for registering model ([c08bd86](https://github.com/lmatosevic/appweaver/commit/c08bd86fe018a4ffab94bbccf3e92b0ec914462d))
* update skipInstall description ([070b874](https://github.com/lmatosevic/appweaver/commit/070b87456c4c1264c7e01b307f187f16a8d38d3f))
* update test configs ([1321908](https://github.com/lmatosevic/appweaver/commit/1321908a31a61af726cfca9cd21d352a3b1b7acf))
* update testing cli with true quite mode when running process ([706ad1f](https://github.com/lmatosevic/appweaver/commit/706ad1f8ff7f23b01d32f4df394fbd45f90db1b7))
* update type annotations for server instance in Application class ([222fa72](https://github.com/lmatosevic/appweaver/commit/222fa728a01d3e5888c369e9d40c96f7207ccd35))
* updated tsconfig files, excluded prisma generated code from eslint, fixed linter errors, updated sample project npm scripts ([aa2ef18](https://github.com/lmatosevic/appweaver/commit/aa2ef18c94a830550cfb7e48879e7d55253a9ed1))
* upgrade emailService with bulk and wait methods, add TSDocs for most of common interfaces and classes, separate config types ([8e56bf4](https://github.com/lmatosevic/appweaver/commit/8e56bf4da87d290e458600b9dce2c55ae00e849c))
* use direct database access for reading apiKey instead of resourceService ([8fb8681](https://github.com/lmatosevic/appweaver/commit/8fb8681e50d35a4fe5af7d6702f2f1f1909fb9d3))

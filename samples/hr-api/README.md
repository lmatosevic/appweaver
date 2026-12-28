# HR API

> Appweaver sample - Human Resources API of several companies, with employees, leave requests and documents

An HR system serving several companies from one database: an employee directory with a reporting line, leave requests
approved by managers and booked against yearly balances, salaries only payroll can see, personal documents, and
performance reviews. Every company is a tenant, seeing and changing its own records only.

## What it showcases

| Feature                                                                                | Where                                                                                     |
|----------------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------|
| **Multitenancy** (`tenancy.enabled`): a company is a tenant, kept from the others      | [`appweaver.json`](appweaver.json), [Companies](#companies)                               |
| The `Tenant` model of the framework extended, and served as `/api/companies`           | [`resources/tenant/`](src/resources/tenant/model.ts)                                      |
| Prisma client queries and a cached report scoped to the company (`tenantWhere`)        | [`features/reports/headcount-route.ts`](src/features/reports/headcount-route.ts)          |
| A task opening a company with its administrator (`weaver run company:create`)          | [`tasks/company/create.ts`](src/tasks/company/create.ts)                                  |
| Auth model named `Employee` (not `User`), with UUIDv7 string ids                       | [`resources/employee/model.ts`](src/resources/employee/model.ts)                          |
| Soft delete cascading into every record an employee owns                               | `softDelete` on all employee-owned models                                                 |
| Self-relation for the reporting line (`manager` / `reports` with a count)              | [`resources/employee/model.ts`](src/resources/employee/model.ts)                          |
| **Permission** based access instead of roles, roles only group permissions             | [`features/access/permissions.ts`](src/features/access/permissions.ts)                    |
| Row level read restrictions: own records, the team's, or everyone's                    | [`features/access/team-restriction.ts`](src/features/access/team-restriction.ts)          |
| Write restrictions guarding the fields only HR may change, never above their permissions                              | [`resources/employee/policy.ts`](src/resources/employee/policy.ts)                        |
| Protected files with custom `canAccess` checks (contracts, doctor's notes)             | [`resources/employee-document/policy.ts`](src/resources/employee-document/policy.ts)      |
| Custom routes with a transactional workflow (approve, reject, cancel)                  | [`features/leave/`](src/features/leave/leave-routes.ts)                                   |
| Service hooks: generated employee numbers, business day counting, overlap checks       | [`resources/leave-request/service.ts`](src/resources/leave-request/service.ts)            |
| Resource events: a hire opens a prorated leave balance and gets a welcome email        | [`features/onboarding/`](src/features/onboarding/onboarding-listener.ts)                  |
| Scheduled jobs: yearly leave accrual with carry-over, weekday reminders for managers   | [`features/leave/leave-scheduler.ts`](src/features/leave/leave-scheduler.ts)              |
| Queued emails through `EmailService`, written to the log by the JSON mailer            | [`features/leave/leave-notifications.ts`](src/features/leave/leave-notifications.ts)      |
| A custom model and cached report route built on Prisma `groupBy`                       | [`features/reports/headcount-route.ts`](src/features/reports/headcount-route.ts)          |
| Virtual fields (`fullName`, `yearsOfService`, `remainingDays`)                         | employee and leave balance models                                                         |
| Composite unique constraints (one balance per employee and year)                       | [`resources/leave-balance/model.ts`](src/resources/leave-balance/model.ts)                |
| Aggregates and CSV exports behind permissions                                          | compensation and employee routes                                                          |
| OAuth2 sign-in limited to existing employees (`checkOAuth2User`)                       | [`resources/employee/service.ts`](src/resources/employee/service.ts)                      |
| SQL Server (docker-compose), its enums and JSON stored in string columns               | [`docker-compose.yml`](docker-compose.yml), [`appweaver.json`](appweaver.json)            |
| Redis-free setup: in-memory cache, rate limit, and queue                               | [`appweaver.json`](appweaver.json)                                                        |

## Companies

`"tenancy": { "enabled": true }` of [`appweaver.json`](appweaver.json) is the whole switch: `weaver generate` adds the
`Tenant` model and a `tenantId` column to every model of the application, and the resource services keep every request
inside the company of its employee. No policy, route or model of the sample mentions the tenant for that. What the
sample does on top:

- **Uniqueness per company.** The employee numbers and the department names and codes are unique within a company
  (`unique: [['tenantId', ...]]` in the [employee](src/resources/employee/model.ts) and
  [department](src/resources/department/model.ts) models), so every company starts at `EMP-0001` and has its own
  `Engineering`. The email stays unique for all: it signs in to one company.
- **Queries of the Prisma client.** The framework filters the calls of the resource services, not the Prisma client.
  The queries reading by an id a request names spread `tenantWhere('<Model>')` of `@appweaver/data` into their `where`
  ([leave decisions](src/features/leave/leave-decision.ts), [headcount](src/features/reports/headcount-route.ts)),
  which is the company of the current user, and nothing for a job.
- **Jobs and seeders run for every company.** They skip the policies, so they see every company and name the company
  of what they create: `tenantId: employee.tenantId` in the [leave accrual](src/features/leave/leave-accrual.ts).
- **Opening a company.** Only a call of the application itself creates a tenant:
  [`createCompany`](src/features/companies/create-company.ts) creates it with its administrator in one transaction,
  for the [`company:create`](src/tasks/company/create.ts) task and the seeder of the second company.

```bash
weaver run company:create "Initech" initech admin@initech.example.com   # prints the generated password
```

The roles and their permissions are shared by every company: a role holder acts within their own company only.

## Roles and permissions

| Role       | Permissions                                                                                                  |
|------------|--------------------------------------------------------------------------------------------------------------|
| `Admin`    | all of them                                                                                                  |
| `HR`       | `employee:manage`, `leave:manage`, `leave:approve`, `document:manage`, `review:write`, `review:manage`       |
| `Payroll`  | `payroll:read`, `payroll:write`                                                                              |
| `Manager`  | `leave:approve`, `review:write`                                                                              |
| `Employee` | none, every employee holds it                                                                                |

HR opens and changes the accounts, but nobody grants a role with a permission they do not hold, or changes the roles,
the sign-in or the status of an account holding one ([`grants.ts`](src/features/access/grants.ts)): HR makes a
`Manager`, only an `Admin` makes a `Payroll` user or another `Admin`.

## Getting started

Build the monorepo once from the repository root (`npm install && npm run build`), then in this directory:

```bash
cp .env.example .env             # NODE_ENV=dev and the database password
docker compose up -d sqlserver   # SQL Server on :1433
npm run migrate                  # apply the migrations
npm run seed                     # roles, the admin, and two demo companies
npm run dev                      # http://localhost:5003, Swagger UI at http://localhost:5003/swagger
```

`docker compose up` runs the whole stack instead, its containers setting the `DB_HOST` the URL of `appweaver.json`
references to the `sqlserver` service. The application connects as `sa`, with the password of `.env`, which SQL Server
requires to be at least 8 characters of three kinds (upper and lower case letters, digits, symbols). A SQL Server
installed locally works too, with TCP/IP enabled on port 1433, and `DB_USER` set in `.env` for a login other than `sa`.

SQL Server has no enums and no JSON type, so the enum fields are string columns and the JSON fields (`goals` of the
reviews) are stored serialized, both converted by Appweaver. It also rejects a referential action forming a cycle or a
second path between two tables, so `weaver generate` keeps such an action out of the database (the `NoAction` of the
`manager` and the audit relations in [`schema.prisma`](database/schema.prisma)), and Appweaver applies it on delete.

The seeder prints the generated admin password (`admin@acme.example.com`, the admin of Acme). The demo employees all
sign in with `Passw0rd!`. Acme Corporation:

| Email                             | Role     | Reports to     |
|-----------------------------------|----------|----------------|
| `megan.clark@acme.example.com`    | HR       | -              |
| `michael.turner@acme.example.com` | Manager  | -              |
| `emily.parker@acme.example.com`   | Employee | Michael Turner |
| `jacob.miller@acme.example.com`   | Employee | Michael Turner |
| `tyler.brooks@acme.example.com`   | Intern   | Michael Turner |
| `sarah.mitchell@acme.example.com` | Manager  | -              |
| `ryan.cooper@acme.example.com`    | Employee | Sarah Mitchell |
| `jessica.hayes@acme.example.com`  | Payroll  | Megan Clark    |

Globex Industries, the second company, in the same database:

| Email                               | Role     | Reports to    |
|-------------------------------------|----------|---------------|
| `olivia.bennett@globex.example.com` | Admin    | -             |
| `daniel.foster@globex.example.com`  | Manager  | -             |
| `hannah.reed@globex.example.com`    | Employee | Daniel Foster |

## Try it out

```bash
login() {
  curl -s localhost:5003/auth/login -H 'content-type: application/json' \
    -d "{\"username\":\"$1\",\"password\":\"Passw0rd!\"}" | jq -r .accessToken
}
EMILY=$(login emily.parker@acme.example.com)
MICHAEL=$(login michael.turner@acme.example.com)

# Emily files a week of annual leave, the working days are counted for her
curl -s localhost:5003/api/leave-requests -H "authorization: Bearer $EMILY" -H 'content-type: application/json' \
  -d '{"type":"Annual","startDate":"2026-12-07T00:00:00.000Z","endDate":"2026-12-11T00:00:00.000Z"}' | jq '{id, days, status}'

# Michael, her manager, sees the requests of his team and approves it
curl -s localhost:5003/api/leave-requests/query -H "authorization: Bearer $MICHAEL" -H 'content-type: application/json' -d '{}' \
  | jq '.items[] | {id, employee: .employee.fullName, status}'
curl -s localhost:5003/api/leave-requests/<id>/approve -H "authorization: Bearer $MICHAEL" -H 'content-type: application/json' \
  -d '{"note":"Enjoy!"}' | jq .status

# The days are booked against Emily's balance
curl -s localhost:5003/api/leave-balances/query -H "authorization: Bearer $EMILY" -H 'content-type: application/json' -d '{}' \
  | jq '.items[] | {year, usedDays, remainingDays}'

# Emily only sees her own salary, and cannot move herself to another department
curl -s localhost:5003/api/compensations/query -H "authorization: Bearer $EMILY" -H 'content-type: application/json' -d '{}' | jq .resultCount
curl -s -X PATCH localhost:5003/api/employees/<emily-id> -H "authorization: Bearer $EMILY" -H 'content-type: application/json' \
  -d '{"department":2}' | jq .message
```

Two companies, one database:

```bash
OLIVIA=$(login olivia.bennett@globex.example.com)

# Each sees the employees of their own company, and their own company
curl -s localhost:5003/api/employees/query -H "authorization: Bearer $EMILY" -H 'content-type: application/json' -d '{}' | jq .resultCount
curl -s localhost:5003/api/employees/query -H "authorization: Bearer $OLIVIA" -H 'content-type: application/json' -d '{}' \
  | jq '.items[] | {employeeNumber, fullName}'
curl -s localhost:5003/api/companies/query -H "authorization: Bearer $OLIVIA" -H 'content-type: application/json' -d '{}' | jq '.items[].name'

# An employee of Acme does not exist for Globex, even for its admin
curl -s localhost:5003/api/employees/<emily-id> -H "authorization: Bearer $OLIVIA" | jq .code
```

## Tests

```bash
npm run test  # unit tests
npm run e2e   # end-to-end tests, against the hr-api-test database of SQL Server
```

## License

UNLICENSED

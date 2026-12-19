import { injectService } from '@appweaver/core';
import { db } from '@db/client';
import { createCompany } from '@/features/companies/create-company';
import { openLeaveYear } from '@/features/leave/leave-accrual';

/** Every demo employee signs in with this password. */
const DEMO_PASSWORD = 'Passw0rd!';

/**
 * A second company, Globex, sharing the database with Acme and seeing none of
 * its records. Created through the services, as `weaver run company:create`
 * does: a call of the application itself names the company of a record with
 * `tenantId`, and the hooks of the service number the employees. The event
 * listeners of the application do not run in a seeder, so the leave balances
 * are opened by the function of the yearly job, which gives each balance the
 * company of its employee.
 */
export async function createSecondCompany(): Promise<string> {
  const { tenant, admin } = await createCompany({
    name: 'Globex Industries',
    slug: 'globex',
    admin: {
      firstName: 'Olivia',
      lastName: 'Bennett',
      email: 'olivia.bennett@globex.example.com',
      password: DEMO_PASSWORD
    }
  });
  const tenantId = tenant.id;

  const operations = await injectService('Department').create({
    name: 'Operations',
    code: 'OPS',
    costCenter: 'CC-2100',
    tenantId
  });
  // Acme has an Engineering too: the names are unique within a company
  await injectService('Department').create({
    name: 'Engineering',
    code: 'ENG',
    costCenter: 'CC-2200',
    head: admin.id,
    tenantId
  });
  const analyst = await injectService('Position').create({
    department: operations.id,
    title: 'Operations Analyst',
    level: 'Mid',
    salaryMin: 36000,
    salaryMax: 48000,
    tenantId
  });

  const roles = await db.role.findMany({
    where: { name: { in: ['Manager', 'Employee'] } }
  });
  const role = (name: string) => roles.find((r) => r.name === name)!.id;

  const employees = injectService('Employee');
  const daniel = await employees.create({
    firstName: 'Daniel',
    lastName: 'Foster',
    email: 'daniel.foster@globex.example.com',
    password: DEMO_PASSWORD,
    hireDate: new Date('2022-03-07T00:00:00.000Z'),
    department: operations.id,
    roles: [role('Manager'), role('Employee')],
    tenantId
  });
  await employees.create({
    firstName: 'Hannah',
    lastName: 'Reed',
    email: 'hannah.reed@globex.example.com',
    password: DEMO_PASSWORD,
    hireDate: new Date('2023-09-18T00:00:00.000Z'),
    department: operations.id,
    position: analyst.id,
    manager: daniel.id,
    roles: [role('Employee')],
    tenantId
  });
  await db.department.update({
    where: { id: operations.id },
    data: { headId: daniel.id }
  });

  await openLeaveYear(new Date().getUTCFullYear());

  return `Seeded 3 employees of Globex, their password is ${DEMO_PASSWORD}`;
}

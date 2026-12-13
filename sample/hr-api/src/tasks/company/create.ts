import { randomString } from '@appweaver/common';
import { createTask } from '@appweaver/core';
import db from '@db/client';
import { createCompany } from '@/features/companies/create-company';

/**
 * Opens a company and its administrator, printing the generated password, i.e.
 * `weaver run company:create "Initech" initech admin@initech.example.com`.
 */
export default createTask({
  description: 'Opens a company (a tenant) with its administrator.',
  arguments: {
    name: { required: true, description: 'The name of the company.' },
    slug: { required: true, description: 'Its slug, i.e. initech.' },
    email: { required: true, description: 'The email of its administrator.' }
  },
  run: async ({ args }) => {
    // A letter of each case, a digit and a symbol, whatever the random part holds
    const password = `${randomString(12, { extra: false })}-Aa1`;
    const { tenant, admin } = await createCompany({
      name: args.name,
      slug: args.slug,
      admin: {
        firstName: 'Company',
        lastName: 'Admin',
        email: args.email,
        password
      }
    });

    await onboarded(admin.id);

    console.log(
      `Company ${tenant.name} (${tenant.id}) opened, ${admin.email} signs in with ${password}`
    );
  }
});

/**
 * Waits for the onboarding of the employee, which an event listener runs after
 * the create returns, while the application stops as soon as the task does.
 */
async function onboarded(employeeId: string): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt++) {
    if ((await db.leaveBalance.count({ where: { employeeId } })) > 0) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

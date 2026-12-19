import { injectService } from '@appweaver/core';
import { runTransaction } from '@appweaver/data';
import db from '@db/client';
import { Employee, Tenant } from '@/types';

export type NewCompany = {
  name: string;
  slug: string;
  admin: {
    firstName: string;
    lastName: string;
    email: string;
    password: string;
  };
};

/**
 * Opens a company with its first employee, its administrator. Called by the
 * application itself (a task, a seeder), whose calls skip the policies: only
 * such a call creates a tenant and names the tenant of a record (`tenantId`),
 * a request always writes into the company of its user.
 */
export async function createCompany(
  company: NewCompany
): Promise<{ tenant: Tenant; admin: Employee }> {
  // Together or not at all: a company is never left without its administrator
  return runTransaction(async () => {
    const tenant = await injectService('Tenant').create({
      name: company.name,
      slug: company.slug
    });

    const roles = await db.role.findMany({
      where: { name: { in: ['Admin', 'Employee'] } },
      select: { id: true }
    });
    const admin = await injectService('Employee').create({
      ...company.admin,
      hireDate: new Date(),
      employmentType: 'FullTime',
      roles: roles.map((role) => role.id),
      tenantId: tenant.id
    });

    return { tenant, admin };
  });
}

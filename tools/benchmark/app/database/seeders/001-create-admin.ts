import { injectDatabaseClient } from '@appweaver/core';
import { hashPassword, systemConfig } from '@appweaver/data';

export async function createAdmin(): Promise<void> {
  const db = injectDatabaseClient<any>();
  await db.role.create({ data: { name: 'Admin' } });
  await db.user.create({
    data: {
      email: systemConfig.ADMIN_INITIAL_EMAIL,
      passwordHash: await hashPassword(systemConfig.ADMIN_INITIAL_PASSWORD!),
      verifiedEmail: true,
      roles: { connect: [{ name: 'Admin' }] }
    }
  });
  for (const model of ['category', 'brand']) {
    await db[model].createMany({
      data: Array.from({ length: 20 }, (_, i) => ({
        name: `Benchmark ${model} ${i}`,
        slug: `${model}-${i}`
      }))
    });
  }
}

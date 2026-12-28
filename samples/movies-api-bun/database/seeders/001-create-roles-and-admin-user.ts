import { hashPassword, systemConfig } from '@appweaver/data';
import { randomString } from '@appweaver/common';
import { db } from '@db/client';
import { Role } from '@/features/access/roles';

/** The general permissions only the admin holds. */
const adminPermissions = ['manage', 'view'];

export async function createRolesAndAdminUser(): Promise<void> {
  for (const name of Object.values(Role)) {
    const permissions = name === Role.Admin ? adminPermissions : [];
    await db.role.create({
      data: {
        name,
        permissions: {
          connectOrCreate: permissions.map((permission) => ({
            where: { name: permission },
            create: { name: permission }
          }))
        }
      }
    });
  }

  let password = systemConfig.ADMIN_INITIAL_PASSWORD;
  if (!password) {
    password = randomString(16, { extra: false });
    console.log(
      `Generated admin account: ${systemConfig.ADMIN_INITIAL_EMAIL} / ${password}`
    );
  }

  await db.user.create({
    data: {
      displayName: 'Admin',
      email: systemConfig.ADMIN_INITIAL_EMAIL,
      passwordHash: await hashPassword(password),
      verifiedEmail: true,
      roles: { connect: [{ name: Role.Admin }, { name: Role.Curator }] }
    }
  });
}

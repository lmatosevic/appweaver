import { AuthUser, isPlainObject } from '@appweaver/common';
import { tenantWhere } from '@appweaver/data';
import db from '@db/client';
import { can, PermissionName } from './permissions';

type RoleWithPermissions = { permissions: { name: string }[] };

const roles = { include: { permissions: { select: { name: true } } } };

const holds = (user: AuthUser, granted: RoleWithPermissions[]): boolean =>
  granted
    .flatMap((role) => role.permissions)
    .every(({ name }) => can(user, name as PermissionName));

/** Whether the user holds every permission of the roles, so nobody grants more than they have. */
export async function holdsRoles(
  user: AuthUser,
  input: unknown
): Promise<boolean> {
  const ids = [input]
    .flat()
    .map((role) => (isPlainObject(role) ? role.id : role));
  return holds(
    user,
    await db.role.findMany({ where: { id: { in: ids.map(Number) } }, ...roles })
  );
}

/** Whether the user holds every permission of an account, so nobody takes over one above their own. */
export async function holdsAccount(
  user: AuthUser,
  employeeId: string
): Promise<boolean> {
  const employee = await db.employee.findFirst({
    where: { id: employeeId, ...tenantWhere('Employee') },
    include: { roles }
  });
  // An unknown employee is answered by the service as not found
  return !employee || holds(user, employee.roles);
}

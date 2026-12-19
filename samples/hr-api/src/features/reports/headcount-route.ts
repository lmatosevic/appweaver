import { Type } from 'typebox';
import { currentTenantId } from '@appweaver/core';
import { tenantWhere } from '@appweaver/data';
import { registerModel, registerRoute } from '@appweaver/web';
import db from '@db/client';
import { Permission } from '@/features/access/permissions';

registerModel(
  Type.Object(
    {
      total: Type.Integer(),
      byDepartment: Type.Array(
        Type.Object({
          department: Type.String({ example: 'Engineering' }),
          headcount: Type.Integer()
        })
      ),
      byEmploymentType: Type.Array(
        Type.Object({
          employmentType: Type.String({ example: 'FullTime' }),
          headcount: Type.Integer()
        })
      )
    },
    { $id: 'HeadcountReport' }
  )
);

registerRoute(
  (router) => {
    router.get(
      '/reports/headcount',
      {
        schema: {
          tags: ['Reports'],
          summary: 'Headcount of the active employees',
          description:
            'Grouped by department and by employment type. Terminated employees are left out.',
          response: {
            200: Type.Ref('HeadcountReport')
          }
        }
      },
      async () => {
        // The Prisma client is not filtered by the tenant, unlike the services
        const where = {
          deletedAt: null,
          status: { not: 'Terminated' as const },
          ...tenantWhere('Employee')
        };

        const [departments, byDepartment, byEmploymentType] = await Promise.all(
          [
            db.department.findMany({
              where: tenantWhere('Department'),
              select: { id: true, name: true }
            }),
            db.employee.groupBy({
              by: ['departmentId'],
              where,
              _count: { _all: true }
            }),
            db.employee.groupBy({
              by: ['employmentType'],
              where,
              _count: { _all: true }
            })
          ]
        );

        const names = new Map(departments.map((d) => [d.id, d.name]));

        return {
          total: byEmploymentType.reduce((sum, g) => sum + g._count._all, 0),
          byDepartment: byDepartment
            .map((group) => ({
              department:
                group.departmentId === null
                  ? 'Unassigned'
                  : (names.get(group.departmentId) ?? 'Unknown'),
              headcount: group._count._all
            }))
            .sort((a, b) => b.headcount - a.headcount),
          byEmploymentType: byEmploymentType.map((group) => ({
            employmentType: group.employmentType,
            headcount: group._count._all
          }))
        };
      }
    );
  },
  {
    permissions: [Permission.EmployeeManage],
    // The same report for every manager of a company, so one entry per company, dropped whenever an employee changes
    cache: {
      scope: 'shared',
      ttl: 60_000,
      modelName: 'Employee',
      key: () => `headcount:${currentTenantId()}`
    }
  }
);

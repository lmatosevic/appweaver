import { ErrorCode, ResourceError } from '@appweaver/common';
import { createService, tenantWhere } from '@appweaver/data';
import { currentAuthUser } from '@appweaver/core';
import db from '@db/client';
import { can, Permission } from '@/features/access/permissions';

export default createService({
  modelName: 'PerformanceReview',
  // Managers review their direct reports, review managers anyone
  beforeCreate: async (data) => {
    const user = currentAuthUser();
    if (!user || can(user, Permission.ReviewManage)) {
      return;
    }

    const employeeId =
      typeof data.employee === 'object' ? data.employee.id : data.employee;
    const employee = await db.employee.findFirst({
      where: { id: employeeId, deletedAt: null, ...tenantWhere('Employee') },
      select: { managerId: true }
    });
    if (employee?.managerId !== user.id) {
      throw new ResourceError(
        ErrorCode.ResourceForbidden,
        'Only direct reports can be reviewed',
        { model: 'PerformanceReview', action: 'create' }
      );
    }
  }
});

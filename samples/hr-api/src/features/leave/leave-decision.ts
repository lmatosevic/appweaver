import {
  ApplicationError,
  AuthUser,
  ErrorCode,
  ResourceError
} from '@appweaver/common';
import { injectService } from '@appweaver/core';
import { tenantWhere } from '@appweaver/data';
import db from '@db/client';
import { Prisma } from '@db/client/client';
import { LeaveRequestSingle } from '@/types';
import { HrErrors } from '@/errors';
import { can, Permission } from '@/features/access/permissions';
import { notifyLeaveDecision } from './leave-notifications';

type Decision = 'Approved' | 'Rejected';

/**
 * Approves or rejects a pending request. A manager decides for their direct
 * reports, a leave manager for anyone, and nobody for themselves. An approved
 * annual leave is booked against the balance of the year it starts in.
 */
export async function decideLeaveRequest(
  id: number,
  decision: Decision,
  decider: AuthUser,
  note?: string
): Promise<LeaveRequestSingle> {
  const decided = await db.$transaction(async (tx) => {
    // Found by its id with the Prisma client, which the tenant does not filter: a request of another company is
    // not found
    const request = await tx.leaveRequest.findFirst({
      where: { id, deletedAt: null, ...tenantWhere('LeaveRequest') },
      include: { employee: true }
    });
    if (!request?.employee) {
      throw new ResourceError(
        ErrorCode.ResourceNotFound,
        'Leave request not found',
        {
          model: 'LeaveRequest',
          id: id
        }
      );
    }

    const { employee } = request;
    if (employee.id === decider.id) {
      throw new ResourceError(
        ErrorCode.ResourceForbidden,
        'Own leave requests are decided by someone else',
        { model: 'LeaveRequest', action: 'decide' }
      );
    }
    if (
      employee.managerId !== decider.id &&
      !can(decider, Permission.LeaveManage)
    ) {
      throw new ResourceError(
        ErrorCode.ResourceForbidden,
        'Only the manager of the employee can decide',
        { model: 'LeaveRequest', action: 'decide' }
      );
    }
    if (request.status !== 'Pending') {
      throw await alreadyDecided(tx, id);
    }

    // Only one of the concurrent decisions finds the request still pending
    const { count } = await tx.leaveRequest.updateMany({
      where: { id, status: 'Pending' },
      data: {
        status: decision,
        decidedAt: new Date(),
        decidedById: String(decider.id),
        decisionNote: note ?? null
      }
    });
    if (count === 0) {
      throw await alreadyDecided(tx, id);
    }

    if (decision === 'Approved' && request.type === 'Annual') {
      const year = request.startDate.getUTCFullYear();
      const balance = await tx.leaveBalance.findFirst({
        where: { employeeId: employee.id, year, deletedAt: null }
      });
      if (!balance) {
        throw new ApplicationError(
          HrErrors.LeaveBalanceMissing,
          `No leave balance for ${year}`,
          { year }
        );
      }

      const remaining =
        balance.allowanceDays + balance.carriedOverDays - balance.usedDays;
      // Booked only while the days are still there, another request of the
      // employee may be approved at the same time
      const booked =
        request.days <= remaining &&
        (await tx.leaveBalance.updateMany({
          where: {
            id: balance.id,
            usedDays: {
              lte:
                balance.allowanceDays + balance.carriedOverDays - request.days
            }
          },
          data: { usedDays: { increment: request.days } }
        }));
      if (!booked || booked.count === 0) {
        throw new ApplicationError(
          HrErrors.LeaveBalanceExceeded,
          `Not enough leave days: ${request.days} requested, ${remaining} remaining`,
          { requested: request.days, remaining }
        );
      }
    }

    return tx.leaveRequest.findUniqueOrThrow({
      where: { id },
      include: { employee: true }
    });
  });

  await notifyLeaveDecision(decided.employee!, decided);

  return injectService('LeaveRequest').find(id);
}

/**
 * Withdraws a request that is still pending, or an approved one that has not
 * started yet, giving the booked days back to the balance.
 */
export async function cancelLeaveRequest(
  id: number,
  user: AuthUser
): Promise<LeaveRequestSingle> {
  await db.$transaction(async (tx) => {
    const request = await tx.leaveRequest.findFirst({
      where: { id, deletedAt: null, ...tenantWhere('LeaveRequest') }
    });
    if (!request) {
      throw new ResourceError(
        ErrorCode.ResourceNotFound,
        'Leave request not found',
        {
          model: 'LeaveRequest',
          id: id
        }
      );
    }
    if (request.employeeId !== user.id && !can(user, Permission.LeaveManage)) {
      throw new ResourceError(
        ErrorCode.ResourceForbidden,
        'Only the employee can cancel the request',
        { model: 'LeaveRequest', action: 'cancel' }
      );
    }

    const cancellable =
      request.status === 'Pending' ||
      (request.status === 'Approved' && request.startDate > new Date());
    // The status it was read with, so the days are given back once and a
    // request decided meanwhile is not cancelled as a pending one
    const cancelled =
      cancellable &&
      (await tx.leaveRequest.updateMany({
        where: { id, status: request.status },
        data: { status: 'Cancelled' }
      }));
    if (!cancelled || cancelled.count === 0) {
      const status = await statusOf(tx, id);
      throw new ApplicationError(
        HrErrors.LeaveNotCancellable,
        `A ${status.toLowerCase()} leave request cannot be cancelled`,
        { status }
      );
    }

    if (request.status === 'Approved' && request.type === 'Annual') {
      await tx.leaveBalance.updateMany({
        where: {
          employeeId: request.employeeId ?? undefined,
          year: request.startDate.getUTCFullYear(),
          deletedAt: null
        },
        data: { usedDays: { decrement: request.days } }
      });
    }
  });

  return injectService('LeaveRequest').find(id);
}

async function statusOf(
  tx: Prisma.TransactionClient,
  id: number
): Promise<string> {
  const { status } = await tx.leaveRequest.findUniqueOrThrow({
    where: { id },
    select: { status: true }
  });
  return status;
}

async function alreadyDecided(
  tx: Prisma.TransactionClient,
  id: number
): Promise<ApplicationError> {
  const status = await statusOf(tx, id);
  return new ApplicationError(
    HrErrors.LeaveAlreadyDecided,
    `Leave request is already ${status}`,
    { status }
  );
}

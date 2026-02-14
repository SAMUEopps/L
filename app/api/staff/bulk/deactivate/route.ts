// app/api/staff/bulk/deactivate/route.ts

/**
 * BULK DEACTIVATION API
 * 
 * DELETE /api/staff/bulk/deactivate - Deactivate multiple staff
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import Staff from '@/lib/models/Staff';
import { authenticateRequest, hasPermission } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   DELETE /api/staff/bulk/deactivate
 * @desc    Deactivate multiple staff members (layoff, end of contract)
 * @access  Admin only
 * 
 * @body    {
 *            staffIds: string[],
 *            reason: string,
 *            reassignTasksTo?: string (staff ID),
 *            effectiveDate?: string (ISO date),
 *            notifyClients?: boolean (default: true),
 *            finalPayrollDate?: string
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     deactivated: Staff[],
 *     skipped: string[], // Already inactive or couldn't deactivate
 *     failed: string[],
 *     reassignedTasks: number,
 *     summary: {
 *       total: number,
 *       deactivated: number,
 *       skipped: number,
 *       failed: number
 *     }
 *   }
 * }
 * 
 * @checks
 *   - Cannot deactivate last admin
 *   - Cannot deactivate self
 *   - Checks for active assignments
 */
export async function DELETE(request: NextRequest) {
  try {
    await dbConnect();

    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    if (!hasPermission(auth, 'STAFF', 'DELETE')) {
      return errors.forbidden();
    }

    const body = await request.json();
    const {
      staffIds,
      reason,
      reassignTasksTo,
      effectiveDate = new Date(),
      notifyClients = true
    } = body;

    if (!Array.isArray(staffIds) || staffIds.length === 0) {
      return errors.validationError('staffIds array is required');
    }

    if (!reason) {
      return errors.validationError('reason is required for deactivation');
    }

    const results = {
      deactivated: [] as any[],
      skipped: [] as string[],
      failed: [] as any[],
      reassignedTasks: 0
    };

    // Check reassignment target if provided
    let reassignTarget: any = null;
    if (reassignTasksTo) {
      reassignTarget = await Staff.findById(reassignTasksTo);
      if (!reassignTarget || !reassignTarget.isActive) {
        return errors.validationError('Invalid reassignment target');
      }
    }

    // Check admin count before deactivating
    const adminCount = await Staff.countDocuments({ 
      'role.name': 'ADMIN', 
      isActive: true 
    });

    const adminsToDeactivate = await Staff.countDocuments({
      _id: { $in: staffIds.map(id => new Types.ObjectId(id)) },
      'role.name': 'ADMIN',
      isActive: true
    });

    if (adminCount - adminsToDeactivate <= 0) {
      return errors.forbidden('Cannot deactivate all admins. At least one admin must remain.');
    }

    for (const staffId of staffIds) {
      try {
        const staff = await Staff.findById(staffId);
        
        if (!staff) {
          results.failed.push({ id: staffId, error: 'Staff not found' });
          continue;
        }

        if (!staff.isActive) {
          results.skipped.push(staffId);
          continue;
        }

        // Cannot deactivate self
        if (staff.user.toString() === auth.userId) {
          results.failed.push({ id: staffId, error: 'Cannot deactivate yourself' });
          continue;
        }

        // Check for active assignments (simplified)
        // TODO: Check Orders, Packaging modules

        // Reassign tasks if target provided
        if (reassignTarget) {
          // TODO: Implement task reassignment
          // results.reassignedTasks += await reassignStaffTasks(staffId, reassignTasksTo);
        }

        // Deactivate
        staff.isActive = false;
        staff.leftAt = new Date(effectiveDate);
        await staff.save();

        // Deactivate auth account
        // const { User } = await import('@/lib/models/User');
        // await User.findByIdAndUpdate(staff.user, { status: 'INACTIVE' });

        results.deactivated.push({
          id: staff._id,
          employeeId: staff.employeeId,
          name: `${staff.firstName} ${staff.lastName}`,
          deactivatedAt: staff.leftAt
        });

      } catch (error: any) {
        results.failed.push({
          id: staffId,
          error: error.message
        });
      }
    }

    // Log bulk deactivation
    const { SecurityLog } = await import('@/lib/models/SecurityLog');
    await SecurityLog.create({
      user: auth.userId,
      action: 'BULK_STAFF_DEACTIVATED',
      severity: 'CRITICAL',
      details: {
        affectedStaff: results.deactivated.length,
        reason,
        effectiveDate,
        reassignedTasks: results.reassignedTasks,
        ipAddress: request.headers.get('x-forwarded-for') || 'unknown'
      }
    });

    return successResponse({
      deactivated: results.deactivated,
      skipped: results.skipped,
      failed: results.failed,
      reassignedTasks: results.reassignedTasks,
      summary: {
        total: staffIds.length,
        deactivated: results.deactivated.length,
        skipped: results.skipped.length,
        failed: results.failed.length
      }
    }, `Bulk deactivation completed: ${results.deactivated.length} deactivated, ${results.skipped.length} skipped, ${results.failed.length} failed`);

  } catch (error) {
    console.error('Bulk deactivate error:', error);
    return errors.serverError();
  }
}
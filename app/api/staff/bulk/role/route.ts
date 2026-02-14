// app/api/staff/bulk/role/route.ts

/**
 * BULK ROLE CHANGE API
 * 
 * PATCH /api/staff/bulk/role - Change role for multiple staff
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import Staff from '@/lib/models/Staff';
import { authenticateRequest, hasPermission } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   PATCH /api/staff/bulk/role
 * @desc    Change role for multiple staff members (reorganization)
 * @access  Admin only
 * 
 * @body    {
 *            staffIds: string[],
 *            newRole: 'JACKY' | 'GILBERT' | 'GEORGE' | 'ADMIN' | 'DELIVERY' | 'VIEWER',
 *            effectiveDate?: string (ISO date, default: now),
 *            reason: string,
 *            preserveCustomPermissions?: boolean (default: false)
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     updated: Staff[],
 *     failed: string[],
 *     summary: {
 *       total: number,
 *       updated: number,
 *       failed: number
 *     }
 *   }
 * }
 * 
 * @sideEffects
 *   - Re-applies role template to each staff
 *   - Clears custom permissions unless preserved
 *   - Logs to security audit
 *   - Notifies affected staff
 */
export async function PATCH(request: NextRequest) {
  try {
    await dbConnect();

    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    if (!hasPermission(auth, 'STAFF', 'ADMIN')) {
      return errors.forbidden();
    }

    const body = await request.json();
    const {
      staffIds,
      newRole,
      effectiveDate = new Date(),
      reason,
      preserveCustomPermissions = false
    } = body;

    if (!Array.isArray(staffIds) || staffIds.length === 0) {
      return errors.validationError('staffIds array is required');
    }

    if (!newRole) {
      return errors.validationError('newRole is required');
    }

    if (!reason) {
      return errors.validationError('reason is required for bulk role change');
    }

    const results = {
      updated: [] as any[],
      failed: [] as any[]
    };

    for (const staffId of staffIds) {
      try {
        const staff = await Staff.findById(staffId);
        
        if (!staff) {
          results.failed.push({ id: staffId, error: 'Staff not found' });
          continue;
        }

        const oldRole = staff.role.name;

        // Create new staff object with role template
        const newStaff = await (Staff as any).createWithRole(
          staff.user,
          staff.employeeId,
          { firstName: staff.firstName, lastName: staff.lastName, email: staff.email, phone: staff.phone },
          newRole
        );

        // Preserve data
        newStaff._id = staff._id;
        newStaff.activity = staff.activity;
        newStaff.metrics = staff.metrics;
        newStaff.joinedAt = staff.joinedAt;
        newStaff.schedule = staff.schedule;
        
        // Preserve custom permissions if requested
        if (preserveCustomPermissions && staff.customPermissions?.length > 0) {
          newStaff.customPermissions = staff.customPermissions;
        }

        await Staff.deleteOne({ _id: staff._id });
        await newStaff.save();

        results.updated.push({
          id: staff._id,
          employeeId: staff.employeeId,
          name: `${staff.firstName} ${staff.lastName}`,
          oldRole,
          newRole
        });

      } catch (error: any) {
        results.failed.push({
          id: staffId,
          error: error.message
        });
      }
    }

    // Log bulk role change
    const { SecurityLog } = await import('@/lib/models/SecurityLog');
    await SecurityLog.create({
      user: auth.userId,
      action: 'BULK_ROLE_CHANGED',
      severity: 'WARNING',
      details: {
        affectedStaff: results.updated.length,
        newRole,
        reason,
        effectiveDate,
        ipAddress: request.headers.get('x-forwarded-for') || 'unknown'
      }
    });

    return successResponse({
      updated: results.updated,
      failed: results.failed,
      summary: {
        total: staffIds.length,
        updated: results.updated.length,
        failed: results.failed.length
      }
    }, `Bulk role change completed: ${results.updated.length} updated, ${results.failed.length} failed`);

  } catch (error: any) {
    console.error('Bulk role change error:', error);
    
    if (error.message.includes('Unknown role')) {
      return errors.validationError(error.message);
    }
    
    return errors.serverError();
  }
}
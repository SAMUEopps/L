// app/api/staff/bulk/route.ts

/**
 * BULK STAFF OPERATIONS API
 * 
 * POST /api/staff/bulk - Create multiple staff members
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import Staff from '@/lib/models/Staff';
import { authenticateRequest, hasPermission } from '@/lib/middleware/auth';
import { successResponse, createdResponse, errors } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   POST /api/staff/bulk
 * @desc    Create multiple staff members at once (onboarding)
 * @access  Admin only
 * 
 * @body    {
 *            staff: [
 *              {
 *                user: string (ObjectId),
 *                employeeId: string,
 *                firstName: string,
 *                lastName: string,
 *                email: string,
 *                phone: string,
 *                role: string,
 *                schedule?: object
 *              }
 *            ],
 *            sendWelcomeEmails: boolean (default: true),
 *            assignDefaultSchedule: boolean (default: true),
 *            skipDuplicates: boolean (default: true) // Skip if employeeId exists
 *          }
 * 
 * @response 201 {
 *   success: true,
 *   data: {
 *     created: Staff[],
 *     skipped: string[], // employeeIds that were skipped
 *     failed: [
 *       {
 *         employeeId: string,
 *         error: string
 *       }
 *     ],
 *     summary: {
 *       totalRequested: number,
 *       created: number,
 *       skipped: number,
 *       failed: number
 *     }
 *   },
 *   message: 'Bulk creation completed'
 * }
 * 
 * @sideEffects
 *   - Sends welcome emails if enabled
 *   - Logs bulk operation to security audit
 *   - Each staff gets role template applied
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    if (!hasPermission(auth, 'STAFF', 'CREATE')) {
      return errors.forbidden();
    }

    const body = await request.json();
    const {
      staff: staffList,
      sendWelcomeEmails = true,
      assignDefaultSchedule = true,
      skipDuplicates = true
    } = body;

    if (!Array.isArray(staffList) || staffList.length === 0) {
      return errors.validationError('staff array is required');
    }

    if (staffList.length > 50) {
      return errors.validationError('Maximum 50 staff members per bulk operation');
    }

    const results = {
      created: [] as any[],
      skipped: [] as string[],
      failed: [] as any[]
    };

    // Process each staff member
    for (const staffData of staffList) {
      try {
        const {
          user,
          employeeId,
          firstName,
          lastName,
          email,
          phone,
          role,
          schedule
        } = staffData;

        // Validation
        if (!user || !employeeId || !firstName || !lastName || !email || !phone || !role) {
          results.failed.push({
            employeeId: employeeId || 'unknown',
            error: 'Missing required fields'
          });
          continue;
        }

        // Check for existing
        if (skipDuplicates) {
          const exists = await Staff.findOne({
            $or: [
              { employeeId: employeeId.toUpperCase() },
              { email: email.toLowerCase() }
            ]
          });

          if (exists) {
            results.skipped.push(employeeId);
            continue;
          }
        }

        // Create with role template
        const staff = await (Staff as any).createWithRole(
          new Types.ObjectId(user),
          employeeId.toUpperCase(),
          { firstName, lastName, email: email.toLowerCase(), phone },
          role
        );

        if (schedule && !assignDefaultSchedule) {
          staff.schedule = schedule;
          await staff.save();
        }

        results.created.push({
          _id: staff._id,
          employeeId: staff.employeeId,
          name: `${staff.firstName} ${staff.lastName}`,
          role: staff.role.name
        });

      } catch (error: any) {
        results.failed.push({
          employeeId: staffData.employeeId || 'unknown',
          error: error.message
        });
      }
    }

    // Log bulk operation
    const { SecurityLog } = await import('@/lib/models/SecurityLog');
    await SecurityLog.create({
      user: auth.userId,
      action: 'BULK_STAFF_CREATED',
      severity: 'INFO',
      details: {
        totalRequested: staffList.length,
        created: results.created.length,
        skipped: results.skipped.length,
        failed: results.failed.length,
        ipAddress: request.headers.get('x-forwarded-for') || 'unknown'
      }
    });

    return createdResponse({
      created: results.created,
      skipped: results.skipped,
      failed: results.failed,
      summary: {
        totalRequested: staffList.length,
        created: results.created.length,
        skipped: results.skipped.length,
        failed: results.failed.length
      }
    }, `Bulk creation completed: ${results.created.length} created, ${results.skipped.length} skipped, ${results.failed.length} failed`);

  } catch (error) {
    console.error('Bulk create error:', error);
    return errors.serverError();
  }
}
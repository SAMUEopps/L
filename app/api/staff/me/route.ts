// app/api/staff/me/route.ts

/**
 * STAFF SELF-SERVICE API
 * 
 * GET /api/staff/me - Get own complete profile
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import Staff from '@/lib/models/Staff';
import { authenticateRequest } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   GET /api/staff/me
 * @desc    Get current user's staff profile with full details
 * @access  Any authenticated staff
 * 
 * @query   {
 *            includeActivity?: boolean (default: true),
 *            activityDays?: number (default: 7),
 *            includeMetrics?: boolean (default: true)
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     profile: Staff,
 *     permissions: {
 *       effective: Permission[],
 *       canApproveOwn: boolean,
 *       maxOrderValue: number,
 *       maxDiscountPercent: number
 *     },
 *     today: {
 *       isWorkingDay: boolean,
 *       schedule: ScheduleDay,
 *       isCurrentlyWorking: boolean,
 *       activityCount: number,
 *       tasksPending: number
 *     },
 *     recentActivity: ActivityLog[],
 *     performance: {
 *       thisMonth: Metrics,
 *       rank: number,
 *       trend: string
 *     }
 *   }
 * }
 * 
 * @note This is a convenience endpoint that aggregates multiple data sources
 *       for the current user's dashboard.
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    // Find staff by user ID from auth token
    const staff = await Staff.findOne({ user: new Types.ObjectId(auth.userId) })
      .populate('user', 'lastLoginAt email');

    if (!staff) {
      return errors.notFound('Staff profile not found. Contact administrator.');
    }

    // Parse query options
    const { searchParams } = new URL(request.url);
    const includeActivity = searchParams.get('includeActivity') !== 'false';
    const activityDays = parseInt(searchParams.get('activityDays') || '7');
    const includeMetrics = searchParams.get('includeMetrics') !== 'false';

    // Get today's info
    const now = new Date();
    const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const todayName = dayNames[now.getDay()];
    const todaySchedule = staff.schedule[todayName as keyof typeof staff.schedule];

    const isWorkingDay = todaySchedule?.isWorkingDay || false;
    const currentTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const isCurrentlyWorking = isWorkingDay && 
      currentTime >= todaySchedule.start && 
      currentTime <= todaySchedule.end &&
      !(todaySchedule.breakStart && currentTime >= todaySchedule.breakStart && currentTime <= todaySchedule.breakEnd);

    // Get recent activity
    let recentActivity = [];
    if (includeActivity && staff.activity) {
      const cutoff = new Date(Date.now() - activityDays * 24 * 60 * 60 * 1000);
      recentActivity = staff.activity
        .filter((a: any) => new Date(a.timestamp) >= cutoff)
        .sort((a: any, b: any) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
        .slice(0, 20);
    }

    // Calculate today's stats
    const todayActivity = staff.activity?.filter((a: any) => 
      new Date(a.timestamp).toDateString() === now.toDateString()
    ) || [];

    const tasksPending = todayActivity.filter((a: any) => 
      a.action === 'ORDER_CREATED'
    ).length - todayActivity.filter((a: any) => 
      ['ORDER_PROCESSED', 'ORDER_CANCELLED'].includes(a.action)
    ).length;

    // Extract key permissions for quick frontend access
    const orderPerm = staff.effectivePermissions.find((p: any) => p.resource === 'ORDER');
    const pricePerm = staff.effectivePermissions.find((p: any) => p.resource === 'PRICE');

    const response = {
      profile: {
        id: staff._id,
        employeeId: staff.employeeId,
        firstName: staff.firstName,
        lastName: staff.lastName,
        fullName: `${staff.firstName} ${staff.lastName}`,
        email: staff.email,
        phone: staff.phone,
        photo: staff.photo,
        role: {
          name: staff.role.name,
          displayName: staff.role.displayName,
          description: staff.role.description
        },
        joinedAt: staff.joinedAt,
        lastLoginAt: (staff.user as any)?.lastLoginAt
      },
      
      permissions: {
        effective: staff.effectivePermissions,
        canCreateOrder: staff.hasPermission('ORDER', 'CREATE'),
        canApproveOrder: staff.hasPermission('ORDER', 'APPROVE'),
        canChangePrice: staff.hasPermission('PRICE', 'UPDATE'),
        canIssueInvoice: staff.hasPermission('INVOICE', 'ISSUE'),
        // Quick access to common limits
        limits: {
          maxOrderValue: orderPerm?.conditions?.maxOrderValue || 0,
          maxDiscountPercent: pricePerm?.conditions?.maxDiscountPercent || 0,
          canApproveOwn: orderPerm?.conditions?.canApproveOwn || false
        }
      },

      today: {
        isWorkingDay,
        schedule: todaySchedule,
        isCurrentlyWorking,
        activityCount: todayActivity.length,
        tasksPending: Math.max(0, tasksPending),
        nextBreak: isWorkingDay && todaySchedule.breakStart && currentTime < todaySchedule.breakStart
          ? todaySchedule.breakStart
          : null
      },

      recentActivity: recentActivity.map((a: any) => ({
        id: a._id || `${a.timestamp}-${a.action}`,
        timestamp: a.timestamp,
        action: a.action,
        resource: a.resource,
        targetNumber: a.targetNumber,
        details: a.details
      })),

      performance: includeMetrics ? {
        thisMonth: staff.metrics || {},
        // These would be calculated from aggregation in production
        rank: 0, // Placeholder
        trend: 'stable' // Placeholder
      } : undefined
    };

    return successResponse(response);

  } catch (error) {
    console.error('Get me error:', error);
    return errors.serverError();
  }
}
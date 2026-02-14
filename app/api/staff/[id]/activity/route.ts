// app/api/staff/[id]/activity/route.ts

/**
 * STAFF ACTIVITY API
 * 
 * GET /api/staff/:id/activity - Get activity log with filtering
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import Staff from '@/lib/models/Staff';
import { authenticateRequest, hasPermission } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

interface RouteParams {
  params: { id: string };
}

/**
 * @route   GET /api/staff/:id/activity
 * @desc    Get staff activity log with filtering and pagination
 * @access  Admin (any staff), Staff (own activity only)
 * 
 * @query   {
 *            startDate?: string (ISO date),
 *            endDate?: string (ISO date),
 *            action?: 'ORDER_CREATED' | 'INVOICE_ISSUED' | etc.,
 *            resource?: 'ORDER' | 'INVOICE' | etc.,
 *            page?: number (default: 1),
 *            limit?: number (default: 50, max: 200),
 *            sort?: 'asc' | 'desc' (default: 'desc')
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: [
 *     {
 *       id: string,
 *       timestamp: Date,
 *       action: string,
 *       resource: string,
 *       targetId?: ObjectId,
 *       targetNumber?: string,
 *       details: {...},
 *       duration?: number
 *     }
 *   ],
 *   meta: {
 *     page, limit, total, pages,
 *     dateRange: { start, end }
 *   }
 * }
 * 
 * @example
 * GET /api/staff/507f1f77bcf86cd799439101/activity?startDate=2024-01-01&action=ORDER_CREATED
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const { id } = params;

    // Authenticate
    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    // Check permissions
    const isSelf = id === 'me' || id === auth.userId;
    const canViewAny = hasPermission(auth, 'STAFF', 'READ');

    if (!isSelf && !canViewAny) {
      return errors.forbidden();
    }

    // Get staff
    let staff;
    if (id === 'me') {
      staff = await Staff.findOne({ user: new Types.ObjectId(auth.userId) }).select('activity');
    } else {
      staff = await Staff.findById(id).select('activity firstName lastName');
    }

    if (!staff) {
      return errors.notFound('Staff member');
    }

    // Parse query filters
    const { searchParams } = new URL(request.url);
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');
    const action = searchParams.get('action');
    const resource = searchParams.get('resource');
    const page = parseInt(searchParams.get('page') || '1');
    const limit = Math.min(parseInt(searchParams.get('limit') || '50'), 200);
    const sort = searchParams.get('sort') || 'desc';

    // Filter activity array
    let filteredActivity = [...(staff.activity || [])];

    // Date range filter
    if (startDate || endDate) {
      const start = startDate ? new Date(startDate) : new Date(0);
      const end = endDate ? new Date(endDate) : new Date();
      
      filteredActivity = filteredActivity.filter((a: any) => {
        const ts = new Date(a.timestamp);
        return ts >= start && ts <= end;
      });
    }

    // Action filter
    if (action) {
      filteredActivity = filteredActivity.filter((a: any) => a.action === action);
    }

    // Resource filter
    if (resource) {
      filteredActivity = filteredActivity.filter((a: any) => a.resource === resource);
    }

    // Sort
    filteredActivity.sort((a: any, b: any) => {
      const aTime = new Date(a.timestamp).getTime();
      const bTime = new Date(b.timestamp).getTime();
      return sort === 'asc' ? aTime - bTime : bTime - aTime;
    });

    // Paginate
    const total = filteredActivity.length;
    const startIndex = (page - 1) * limit;
    const paginatedActivity = filteredActivity.slice(startIndex, startIndex + limit);

    // Format response
    const formattedActivity = paginatedActivity.map((a: any, index: number) => ({
      id: `${staff._id}-${startIndex + index}`,
      timestamp: a.timestamp,
      action: a.action,
      resource: a.resource,
      targetId: a.targetId,
      targetNumber: a.targetNumber,
      details: a.details,
      ipAddress: canViewAny ? a.ipAddress : undefined,
      duration: a.duration
    }));

    return successResponse(formattedActivity, undefined, {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit),
      dateRange: {
        start: startDate || filteredActivity[filteredActivity.length - 1]?.timestamp,
        end: endDate || filteredActivity[0]?.timestamp
      }
    });

  } catch (error) {
    console.error('Get activity error:', error);
    return errors.serverError();
  }
}
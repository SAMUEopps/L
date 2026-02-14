// app/api/dashboard/configs/[id]/alerts/route.ts
/**
 * UPDATE ALERT THRESHOLDS API
 * 
 * PATCH /api/dashboard/configs/:id/alerts
 * Modify alert configuration
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { DashboardConfig } from '@/lib/models/Dashboard';
import { Types } from 'mongoose';

interface RouteParams {
  params: { id: string };
}

const successResponse = (data: any, message?: string) => 
  NextResponse.json({ success: true, data, message });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   PATCH /api/dashboard/configs/:id/alerts
 * @desc    Update alert thresholds
 * @access  Private - Owner or Admin only
 * 
 * Request Body:
 * {
 *   "alerts": {
 *     "lowStock": 5,
 *     "overdueInvoice": 15,
 *     "highValueOrder": 50000
 *   }
 * }
 */
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { id } = params;
    if (!Types.ObjectId.isValid(id)) {
      return errorResponse('Invalid dashboard ID', 400);
    }

    const config = await DashboardConfig.findById(id);
    if (!config) {
      return errorResponse('Dashboard configuration not found', 404);
    }

    // Only owner or admin can modify alerts
    const userId = new Types.ObjectId(session.user.id);
    const isOwner = config.owner.toString() === userId.toString();
    const isAdmin = session.user.role === 'admin';

    if (!isOwner && !isAdmin) {
      return errorResponse('Only owner or admin can modify alerts', 403);
    }

    const body = await request.json();

    if (!body.alerts || typeof body.alerts !== 'object') {
      return errorResponse('Alerts object is required');
    }

    // Merge with existing alerts
    config.alerts = {
      ...config.alerts,
      ...body.alerts
    };
    config.updatedAt = new Date();
    
    await config.save();

    return successResponse(config.alerts, 'Alert thresholds updated successfully');

  } catch (error: any) {
    console.error('[ERROR] Update alerts:', error);
    return errorResponse(error.message || 'Server error', 500);
  }
}
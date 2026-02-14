// app/api/dashboard/configs/[id]/share/route.ts
/**
 * SHARE DASHBOARD API
 * 
 * POST /api/dashboard/configs/:id/share
 * Share dashboard with other staff members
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
 * @route   POST /api/dashboard/configs/:id/share
 * @desc    Share dashboard with staff member
 * @access  Private - Owner or Admin only
 * 
 * Request Body:
 * {
 *   "staffId": "507f1f77bcf86cd799439102",
 *   "widgets": ["SALES_TODAY", "PENDING_ORDERS"],
 *   "canConfigure": false,
 *   "alertLevel": "RELEVANT"
 * }
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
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

    // Only owner or admin can share
    const userId = new Types.ObjectId(session.user.id);
    const isOwner = config.owner.toString() === userId.toString();
    const isAdmin = session.user.role === 'admin';

    if (!isOwner && !isAdmin) {
      return errorResponse('Only owner or admin can share dashboard', 403);
    }

    const body = await request.json();

    if (!body.staffId || !Types.ObjectId.isValid(body.staffId)) {
      return errorResponse('Valid staffId is required');
    }

    const staffId = new Types.ObjectId(body.staffId);

    // Check if already shared
    const existingIndex = config.sharedWith.findIndex((s: any) => 
      s.staffId.toString() === staffId.toString()
    );

    const shareConfig = {
      staffId,
      widgets: body.widgets || config.widgets.map((w: any) => w.type),
      canConfigure: body.canConfigure || false,
      alertLevel: body.alertLevel || 'RELEVANT'
    };

    if (existingIndex >= 0) {
      // Update existing share
      config.sharedWith[existingIndex] = shareConfig;
    } else {
      // Add new share
      config.sharedWith.push(shareConfig);
    }

    await config.save();

    return successResponse(
      { sharedWith: config.sharedWith },
      existingIndex >= 0 ? 'Share permissions updated' : 'Dashboard shared successfully'
    );

  } catch (error: any) {
    console.error('[ERROR] Share dashboard:', error);
    return errorResponse(error.message || 'Server error', 500);
  }
}

/**
 * @route   DELETE /api/dashboard/configs/:id/share
 * @desc    Remove sharing for a staff member
 * @access  Private - Owner or Admin only
 */
export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { id } = params;
    const { searchParams } = new URL(request.url);
    const staffId = searchParams.get('staffId');

    if (!staffId || !Types.ObjectId.isValid(staffId)) {
      return errorResponse('Valid staffId query parameter is required', 400);
    }

    const config = await DashboardConfig.findById(id);
    if (!config) {
      return errorResponse('Dashboard configuration not found', 404);
    }

    const userId = new Types.ObjectId(session.user.id);
    const isOwner = config.owner.toString() === userId.toString();
    const isAdmin = session.user.role === 'admin';

    if (!isOwner && !isAdmin) {
      return errorResponse('Only owner or admin can modify sharing', 403);
    }

    // Remove from sharedWith array
    config.sharedWith = config.sharedWith.filter((s: any) => 
      s.staffId.toString() !== staffId
    );
    
    await config.save();

    return successResponse(
      { sharedWith: config.sharedWith },
      'Share access removed successfully'
    );

  } catch (error: any) {
    console.error('[ERROR] Remove share:', error);
    return errorResponse(error.message || 'Server error', 500);
  }
}
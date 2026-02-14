// app/api/dashboard/my/route.ts
/**
 * MY DASHBOARD API
 * 
 * GET /api/dashboard/my
 * Get the current user's default dashboard with permissions
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { DashboardConfig } from '@/lib/models/Dashboard';
import { Types } from 'mongoose';

const successResponse = (data: any) => 
  NextResponse.json({ success: true, data });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   GET /api/dashboard/my
 * @desc    Get current user's default dashboard
 * @access  Private - Any authenticated user
 * 
 * Returns:
 * - User's own default dashboard, OR
 * - Dashboard shared with user (filtered to allowed widgets), OR  
 * - Auto-generates default if none exists
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const userId = new Types.ObjectId(session.user.id);
    const userRole = session.user.role;

    // Try to find user's default dashboard
    let config = await DashboardConfig.findOne({
      owner: userId,
      isDefault: true
    }).populate('owner', 'firstName lastName email role');

    // If no default, check for shared dashboards
    if (!config) {
      config = await DashboardConfig.findOne({
        'sharedWith.staffId': userId
      }).populate('owner', 'firstName lastName email role');
    }

    // If still nothing, auto-create default
    if (!config) {
      // Import the default generation logic
      const { generateRoleBasedDashboard } = await import('../configs/default/route');
      const { widgets, alerts } = generateRoleBasedDashboard(userRole);

      config = await DashboardConfig.create({
        owner: userId,
        name: `${userRole.charAt(0).toUpperCase() + userRole.slice(1)} Dashboard`,
        isDefault: true,
        widgets,
        alerts,
        sharedWith: [],
        theme: 'LIGHT',
        refreshGlobal: 60
      });

      await config.populate('owner', 'firstName lastName email role');
    }

    // Determine permissions
    const isOwner = config.owner._id.toString() === userId.toString();
    const shareConfig = config.sharedWith.find((s: any) => 
      s.staffId.toString() === userId.toString()
    );

    const permissions = {
      canConfigure: isOwner || shareConfig?.canConfigure || false,
      alertLevel: isOwner ? 'ALL' : (shareConfig?.alertLevel || 'RELEVANT'),
      isOwner,
      isShared: !!shareConfig
    };

    // Filter widgets if shared user
    let widgets = config.widgets;
    if (!isOwner && shareConfig?.widgets) {
      widgets = config.widgets.filter((w: any) => 
        shareConfig.widgets.includes(w.type)
      );
    }

    return successResponse({
      config: {
        _id: config._id,
        name: config.name,
        isDefault: config.isDefault,
        widgets,
        alerts: config.alerts,
        theme: config.theme,
        refreshGlobal: config.refreshGlobal,
        owner: config.owner,
        createdAt: config.createdAt,
        updatedAt: config.updatedAt
      },
      permissions
    });

  } catch (error: any) {
    console.error('[ERROR] Get my dashboard:', error);
    return errorResponse(error.message || 'Server error', 500);
  }
}
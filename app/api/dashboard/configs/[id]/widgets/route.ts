// app/api/dashboard/configs/[id]/widgets/route.ts
/**
 * UPDATE WIDGET LAYOUT API
 * 
 * PATCH /api/dashboard/configs/:id/widgets
 * Update widget positions, sizes, and settings
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { DashboardConfig, DashboardCache } from '@/lib/models/Dashboard';
import { Types } from 'mongoose';

interface RouteParams {
  params: { id: string };
}

const successResponse = (data: any, message?: string) => 
  NextResponse.json({ success: true, data, message });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   PATCH /api/dashboard/configs/:id/widgets
 * @desc    Update widget layout and configuration
 * @access  Private - Owner or Admin (or shared user with canConfigure)
 * 
 * Request Body:
 * {
 *   "widgets": [
 *     {
 *       "_id": "existing-widget-id", // Optional: for updates
 *       "type": "PROFIT_TODAY",
 *       "position": { "x": 0, "y": 0, "w": 3, "h": 2 },
 *       "refreshInterval": 60,
 *       "title": "Custom Title",
 *       "filters": { "dateRange": "TODAY" }
 *     }
 *   ]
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

    // Authorization check
    const userId = new Types.ObjectId(session.user.id);
    const isOwner = config.owner.toString() === userId.toString();
    const isAdmin = session.user.role === 'admin';
    
    // Check if shared with configure permission
    const shareConfig = config.sharedWith.find((s: any) => 
      s.staffId.toString() === userId.toString()
    );
    const canConfigure = shareConfig?.canConfigure || false;

    if (!isOwner && !isAdmin && !canConfigure) {
      return errorResponse('Not authorized to modify widgets', 403);
    }

    const body = await request.json();

    if (!body.widgets || !Array.isArray(body.widgets)) {
      return errorResponse('Widgets array is required');
    }

    // Validate positions don't overlap
    const positions = body.widgets.map((w: any) => w.position);
    const hasOverlap = checkOverlap(positions);
    if (hasOverlap) {
      return errorResponse('Widget positions cannot overlap');
    }

    // Validate refresh intervals
    const invalidInterval = body.widgets.some((w: any) => 
      w.refreshInterval && w.refreshInterval < 30
    );
    if (invalidInterval) {
      return errorResponse('Refresh interval must be at least 30 seconds');
    }

    // Preserve existing widget IDs if updating
    const updatedWidgets = body.widgets.map((newWidget: any) => {
      const existing = config.widgets.find((w: any) => 
        w._id?.toString() === newWidget._id
      );
      
      if (existing) {
        // Update existing widget
        return {
          ...existing.toObject(),
          ...newWidget,
          _id: existing._id
        };
      }
      
      // New widget
      return newWidget;
    });

    config.widgets = updatedWidgets;
    config.updatedAt = new Date();
    await config.save();

    // Clear cache for this dashboard
    await DashboardCache.deleteMany({ cacheKey: { $regex: `^${id}` } });

    return successResponse(config.widgets, 'Widget layout updated successfully');

  } catch (error: any) {
    console.error('[ERROR] Update widgets:', error);
    return errorResponse(error.message || 'Server error', 500);
  }
}

function checkOverlap(positions: any[]): boolean {
  for (let i = 0; i < positions.length; i++) {
    for (let j = i + 1; j < positions.length; j++) {
      const a = positions[i];
      const b = positions[j];
      const overlap = !(a.x + a.w <= b.x || b.x + b.w <= a.x || 
                       a.y + a.h <= b.y || b.y + b.h <= a.y);
      if (overlap) return true;
    }
  }
  return false;
}
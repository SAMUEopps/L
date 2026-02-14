// app/api/dashboard/configs/[id]/route.ts
/**
 * SINGLE DASHBOARD CONFIG API
 * 
 * GET    /api/dashboard/configs/:id - Get configuration
 * PATCH  /api/dashboard/configs/:id - Update configuration
 * DELETE /api/dashboard/configs/:id - Delete configuration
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
 * @route   GET /api/dashboard/configs/:id
 * @desc    Get single dashboard configuration
 * @access  Private - Owner, Admin, or Shared user
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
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

    const config = await DashboardConfig.findById(id)
      .populate('owner', 'firstName lastName email role')
      .populate('sharedWith.staffId', 'firstName lastName role');

    if (!config) {
      return errorResponse('Dashboard configuration not found', 404);
    }

    // Authorization check
    const userId = new Types.ObjectId(session.user.id);
    const isOwner = config.owner._id.toString() === userId.toString();
    const isAdmin = session.user.role === 'admin';
    const isShared = config.sharedWith.some((s: any) => 
      s.staffId._id.toString() === userId.toString()
    );

    if (!isOwner && !isAdmin && !isShared) {
      return errorResponse('Access denied', 403);
    }

    // If shared user, filter to only allowed widgets
    if (isShared && !isOwner && !isAdmin) {
      const shareConfig = config.sharedWith.find((s: any) => 
        s.staffId._id.toString() === userId.toString()
      );
      
      if (shareConfig && shareConfig.widgets) {
        const allowedWidgets = config.widgets.filter((w: any) => 
          shareConfig.widgets.includes(w.type)
        );
        
        return successResponse({
          ...config.toObject(),
          widgets: allowedWidgets,
          permissions: {
            canConfigure: shareConfig.canConfigure,
            alertLevel: shareConfig.alertLevel,
            isSharedView: true
          }
        });
      }
    }

    return successResponse({
      ...config.toObject(),
      permissions: {
        canConfigure: isOwner || isAdmin,
        alertLevel: 'ALL',
        isSharedView: false
      }
    });

  } catch (error: any) {
    console.error('[ERROR] Get dashboard config:', error);
    return errorResponse(error.message || 'Server error', 500);
  }
}

/**
 * @route   PATCH /api/dashboard/configs/:id
 * @desc    Update dashboard configuration
 * @access  Private - Owner or Admin only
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

    if (!isOwner && !isAdmin) {
      return errorResponse('Only owner or admin can update dashboard', 403);
    }

    const body = await request.json();
    const updates: any = {};

    // Whitelist allowed updates
    if (body.name) updates.name = body.name;
    if (body.theme) updates.theme = body.theme;
    if (body.refreshGlobal) updates.refreshGlobal = body.refreshGlobal;
    
    if (body.widgets) {
      // Validate widget positions
      const positions = body.widgets.map((w: any) => w.position);
      const hasOverlap = checkPositionOverlap(positions);
      if (hasOverlap) {
        return errorResponse('Widget positions cannot overlap');
      }
      updates.widgets = body.widgets;
    }

    if (body.alerts) {
      updates.alerts = { ...config.alerts, ...body.alerts };
    }

    if (body.isDefault !== undefined) {
      // If setting as default, unset others
      if (body.isDefault) {
        await DashboardConfig.updateMany(
          { owner: config.owner, _id: { $ne: id } },
          { $set: { isDefault: false } }
        );
      }
      updates.isDefault = body.isDefault;
    }

    updates.updatedAt = new Date();

    const updated = await DashboardConfig.findByIdAndUpdate(
      id,
      { $set: updates },
      { new: true, runValidators: true }
    ).populate('owner', 'firstName lastName email');

    // Clear associated cache entries
    await DashboardCache.deleteMany({ cacheKey: { $regex: `^${id}` } });

    return successResponse(updated, 'Dashboard configuration updated successfully');

  } catch (error: any) {
    console.error('[ERROR] Update dashboard config:', error);
    return errorResponse(error.message || 'Server error', 500);
  }
}

/**
 * @route   DELETE /api/dashboard/configs/:id
 * @desc    Delete dashboard configuration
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

    if (!isOwner && !isAdmin) {
      return errorResponse('Only owner or admin can delete dashboard', 403);
    }

    // Clear cache entries
    await DashboardCache.deleteMany({ cacheKey: { $regex: `^${id}` } });

    await DashboardConfig.findByIdAndDelete(id);

    return successResponse({ deleted: true, id }, 'Dashboard configuration deleted successfully');

  } catch (error: any) {
    console.error('[ERROR] Delete dashboard config:', error);
    return errorResponse(error.message || 'Server error', 500);
  }
}

function checkPositionOverlap(positions: any[]): boolean {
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
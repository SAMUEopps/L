// app/api/dashboard/configs/route.ts
/**
 * DASHBOARD CONFIGURATIONS API
 * 
 * GET  /api/dashboard/configs - List all configurations (admin/owner)
 * POST /api/dashboard/configs - Create new dashboard configuration
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { DashboardConfig } from '@/lib/models/Dashboard';
import { Types } from 'mongoose';

const successResponse = (data: any, message?: string) => 
  NextResponse.json({ success: true, data, message });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   GET /api/dashboard/configs
 * @desc    List all dashboard configurations for current user
 * @access  Private - Admin sees all, staff sees own/shared
 * 
 * Query Parameters:
 * - includeShared: boolean - Include dashboards shared with user
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { searchParams } = new URL(request.url);
    const includeShared = searchParams.get('includeShared') === 'true';
    const userId = new Types.ObjectId(session.user.id);
    const userRole = session.user.role;

    let query: any = {};

    if (userRole === 'admin') {
      // Admin sees all configs, optionally filtered by owner
      const ownerId = searchParams.get('owner');
      if (ownerId) query.owner = new Types.ObjectId(ownerId);
    } else {
      // Staff sees own configs and optionally shared ones
      query.owner = userId;
      
      if (includeShared) {
        query = {
          $or: [
            { owner: userId },
            { 'sharedWith.staffId': userId }
          ]
        };
      }
    }

    const configs = await DashboardConfig.find(query)
      .populate('owner', 'firstName lastName email')
      .populate('sharedWith.staffId', 'firstName lastName role')
      .sort({ isDefault: -1, updatedAt: -1 })
      .lean();

    return successResponse(configs);

  } catch (error: any) {
    console.error('[ERROR] Get dashboard configs:', error);
    return errorResponse(error.message || 'Server error', 500);
  }
}

/**
 * @route   POST /api/dashboard/configs
 * @desc    Create new dashboard configuration
 * @access  Private - Admin or Staff (own)
 * 
 * Request Body:
 * {
 *   "name": "Sales Performance View",
 *   "isDefault": false,
 *   "widgets": [...],
 *   "alerts": {...},
 *   "sharedWith": [...],
 *   "theme": "LIGHT",
 *   "refreshGlobal": 60
 * }
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const body = await request.json();
    const userId = new Types.ObjectId(session.user.id);

    // Validate required fields
    if (!body.name) {
      return errorResponse('Dashboard name is required');
    }

    if (!body.widgets || !Array.isArray(body.widgets) || body.widgets.length === 0) {
      return errorResponse('At least one widget is required');
    }

    // Validate widget positions (no overlaps)
    const positions = body.widgets.map((w: any) => w.position);
    const hasOverlap = checkPositionOverlap(positions);
    if (hasOverlap) {
      return errorResponse('Widget positions cannot overlap');
    }

    // Validate refresh intervals (minimum 30 seconds)
    const invalidInterval = body.widgets.some((w: any) => 
      w.refreshInterval && w.refreshInterval < 30
    );
    if (invalidInterval) {
      return errorResponse('Refresh interval must be at least 30 seconds');
    }

    // If setting as default, unset other defaults for this owner
    if (body.isDefault) {
      await DashboardConfig.updateMany(
        { owner: userId },
        { $set: { isDefault: false } }
      );
    }

    const config = await DashboardConfig.create({
      owner: userId,
      name: body.name,
      isDefault: body.isDefault || false,
      widgets: body.widgets,
      alerts: body.alerts || {},
      sharedWith: body.sharedWith || [],
      theme: body.theme || 'LIGHT',
      refreshGlobal: body.refreshGlobal || 60
    });

    // Populate owner info for response
    await config.populate('owner', 'firstName lastName email');

    return successResponse(config, 'Dashboard configuration created successfully');

  } catch (error: any) {
    console.error('[ERROR] Create dashboard config:', error);
    return errorResponse(error.message || 'Server error', 500);
  }
}

// Helper: Check for overlapping widget positions
function checkPositionOverlap(positions: any[]): boolean {
  for (let i = 0; i < positions.length; i++) {
    for (let j = i + 1; j < positions.length; j++) {
      const a = positions[i];
      const b = positions[j];
      
      // Check if rectangles overlap
      const overlap = !(a.x + a.w <= b.x || b.x + b.w <= a.x || 
                       a.y + a.h <= b.y || b.y + b.h <= a.y);
      
      if (overlap) return true;
    }
  }
  return false;
}
// app/api/dashboard/alerts/route.ts
/**
 * DASHBOARD ALERTS API
 * 
 * GET  /api/dashboard/alerts - List active alerts
 * POST /api/dashboard/alerts - Create manual alert (admin)
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { DashboardAlert, DashboardConfig } from '@/lib/models/Dashboard';
import { Types } from 'mongoose';

const successResponse = (data: any) => 
  NextResponse.json({ success: true, data });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   GET /api/dashboard/alerts
 * @desc    Get active alerts for current user
 * @access  Private - Any authenticated user
 * 
 * Query Parameters:
 * - severity: INFO | WARNING | CRITICAL
 * - type: STOCK | FINANCIAL | OPERATIONAL | STAFF | CLIENT
 * - acknowledged: boolean
 * - limit: number (default: 50)
 * - dashboardId: string - Check alerts for specific dashboard config
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { searchParams } = new URL(request.url);
    const userId = new Types.ObjectId(session.user.id);
    const userRole = session.user.role;

    // Build query
    const query: any = {
      $or: [
        { expiresAt: { $gt: new Date() } },
        { expiresAt: { $exists: false } }
      ]
    };

    // Filter by severity
    if (searchParams.get('severity')) {
      query.severity = searchParams.get('severity');
    }

    // Filter by type
    if (searchParams.get('type')) {
      query.type = searchParams.get('type');
    }

    // Filter by acknowledged status
    const acknowledged = searchParams.get('acknowledged');
    if (acknowledged !== null) {
      query.acknowledged = acknowledged === 'true';
    }

    // If specific dashboard requested, check permissions and filter
    const dashboardId = searchParams.get('dashboardId');
    if (dashboardId) {
      const config = await DashboardConfig.findById(dashboardId);
      if (config) {
        const isOwner = config.owner.toString() === userId.toString();
        const shareConfig = config.sharedWith.find((s: any) => 
          s.staffId.toString() === userId.toString()
        );

        if (!isOwner && !shareConfig && userRole !== 'admin') {
          return errorResponse('Access denied to this dashboard', 403);
        }

        // Filter by alert level if shared user
        if (shareConfig?.alertLevel === 'RELEVANT') {
          query.severity = { $in: ['WARNING', 'CRITICAL'] };
        } else if (shareConfig?.alertLevel === 'NONE') {
          return successResponse({ alerts: [], unreadCount: 0, criticalCount: 0 });
        }
      }
    }

    const limit = Math.min(parseInt(searchParams.get('limit') || '50'), 100);

    const [alerts, unreadCount, criticalCount] = await Promise.all([
      DashboardAlert.find(query)
        .sort({ createdAt: -1 })
        .limit(limit)
        .populate('acknowledgedBy', 'firstName lastName')
        .lean(),
      
      DashboardAlert.countDocuments({ ...query, acknowledged: false }),
      
      DashboardAlert.countDocuments({ 
        ...query, 
        severity: 'CRITICAL',
        acknowledged: false 
      })
    ]);

    return successResponse({
      alerts,
      unreadCount,
      criticalCount,
      total: alerts.length
    });

  } catch (error: any) {
    console.error('[ERROR] Get alerts:', error);
    return errorResponse(error.message || 'Server error', 500);
  }
}

/**
 * @route   POST /api/dashboard/alerts
 * @desc    Create manual alert (admin only)
 * @access  Private - Admin only
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user || session.user.role !== 'admin') {
      return errorResponse('Admin access required', 403);
    }

    const body = await request.json();

    // Validate required fields
    if (!body.type || !body.severity || !body.title || !body.message) {
      return errorResponse('Missing required fields: type, severity, title, message');
    }

    const alert = await DashboardAlert.create({
      type: body.type,
      severity: body.severity,
      title: body.title,
      message: body.message,
      sourceWidget: body.sourceWidget || 'MANUAL',
      relatedEntity: body.relatedEntity,
      acknowledged: false,
      createdAt: new Date(),
      expiresAt: body.expiresAt || new Date(Date.now() + 24 * 60 * 60 * 1000)
    });

    return successResponse(alert, 'Alert created successfully');

  } catch (error: any) {
    console.error('[ERROR] Create alert:', error);
    return errorResponse(error.message || 'Server error', 500);
  }
}
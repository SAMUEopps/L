// app/api/dashboard/alerts/[id]/resolve/route.ts
/**
 * RESOLVE ALERT API
 * 
 * POST /api/dashboard/alerts/:id/resolve
 * Mark alert as resolved (auto or manual)
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { DashboardAlert } from '@/lib/models/Dashboard';
import { Types } from 'mongoose';

interface RouteParams {
  params: { id: string };
}

const successResponse = (data: any, message?: string) => 
  NextResponse.json({ success: true, data, message });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   POST /api/dashboard/alerts/:id/resolve
 * @desc    Resolve an alert
 * @access  Private - Admin or acknowledged user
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
      return errorResponse('Invalid alert ID', 400);
    }

    const alert = await DashboardAlert.findById(id);
    if (!alert) {
      return errorResponse('Alert not found', 404);
    }

    const userId = new Types.ObjectId(session.user.id);
    const isAdmin = session.user.role === 'admin';
    const isAcknowledger = alert.acknowledgedBy?.toString() === userId.toString();

    if (!isAdmin && !isAcknowledger) {
      return errorResponse('Only admin or acknowledging user can resolve', 403);
    }

    const body = await request.json();

    alert.resolvedAt = new Date();
    alert.autoResolved = body.autoResolved || false;
    
    if (body.notes) {
      alert.message += `\n\n[Resolution Notes]: ${body.notes}`;
    }

    await alert.save();

    return successResponse(
      {
        _id: alert._id,
        resolved: true,
        resolvedAt: alert.resolvedAt,
        autoResolved: alert.autoResolved
      },
      'Alert resolved successfully'
    );

  } catch (error: any) {
    console.error('[ERROR] Resolve alert:', error);
    return errorResponse(error.message || 'Server error', 500);
  }
}
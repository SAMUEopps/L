// app/api/dashboard/alerts/[id]/acknowledge/route.ts
/**
 * ACKNOWLEDGE ALERT API
 * 
 * POST /api/dashboard/alerts/:id/acknowledge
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
 * @route   POST /api/dashboard/alerts/:id/acknowledge
 * @desc    Acknowledge an alert
 * @access  Private - Any authenticated user
 * 
 * Request Body:
 * {
 *   "notes": "Ordered emergency stock from supplier"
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
      return errorResponse('Invalid alert ID', 400);
    }

    const alert = await DashboardAlert.findById(id);
    if (!alert) {
      return errorResponse('Alert not found', 404);
    }

    if (alert.acknowledged) {
      return errorResponse('Alert already acknowledged', 409);
    }

    const body = await request.json();
    const userId = new Types.ObjectId(session.user.id);

    alert.acknowledged = true;
    alert.acknowledgedBy = userId;
    alert.acknowledgedAt = new Date();
    
    // Add notes if provided
    if (body.notes) {
      alert.message += `\n\n[Acknowledgment Notes]: ${body.notes}`;
    }

    await alert.save();

    return successResponse(
      {
        _id: alert._id,
        acknowledged: true,
        acknowledgedAt: alert.acknowledgedAt,
        acknowledgedBy: session.user.name || session.user.email
      },
      'Alert acknowledged successfully'
    );

  } catch (error: any) {
    console.error('[ERROR] Acknowledge alert:', error);
    return errorResponse(error.message || 'Server error', 500);
  }
}
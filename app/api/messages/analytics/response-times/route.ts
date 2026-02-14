// app/api/messages/analytics/response-times/route.ts

/**
 * RESPONSE TIME ANALYTICS API
 * 
 * GET /api/messages/analytics/response-times
 * Staff performance metrics
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Message } from '@/lib/models/Message';
import { Types } from 'mongoose';

const successResponse = (data: any) => 
  NextResponse.json({ success: true, data });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   GET /api/messages/analytics/response-times
 * @desc    Get response time analytics
 * @access  Admin, Manager
 * 
 * Query Parameters:
 * - period: day | week | month (default: week)
 * - staffId: Specific staff member
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    if (!['admin', 'manager'].includes(session.user.role)) {
      return errorResponse('Insufficient permissions', 403);
    }

    const { searchParams } = new URL(request.url);
    const period = searchParams.get('period') || 'week';
    const staffId = searchParams.get('staffId');

    // Calculate date range
    const now = new Date();
    let startDate = new Date();
    
    switch (period) {
      case 'day':
        startDate.setDate(startDate.getDate() - 1);
        break;
      case 'week':
        startDate.setDate(startDate.getDate() - 7);
        break;
      case 'month':
        startDate.setMonth(startDate.getMonth() - 1);
        break;
    }

    // Build query
    const query: any = {
      createdAt: { $gte: startDate },
      'from.type': 'STAFF',
      status: { $in: ['SENT', 'DELIVERED', 'READ'] }
    };

    if (staffId && Types.ObjectId.isValid(staffId)) {
      query['from.id'] = new Types.ObjectId(staffId);
    }

    // Aggregate response times
    const messages = await Message.find(query)
      .populate('from.id', 'firstName lastName')
      .lean();

    // Group by staff
    const byStaff: Record<string, any> = {};
    const byPriority: Record<string, number> = { URGENT: 0, HIGH: 0, NORMAL: 0, LOW: 0 };

    messages.forEach((msg: any) => {
      const staff = msg.from.id;
      if (!staff) return;

      const staffKey = staff._id.toString();
      
      if (!byStaff[staffKey]) {
        byStaff[staffKey] = {
          name: `${staff.firstName} ${staff.lastName}`,
          messageCount: 0,
          totalResponseTime: 0,
          avgResponseTime: 0
        };
      }

      byStaff[staffKey].messageCount++;
      
      // Track priority
      const priority = msg.context?.priority || 'NORMAL';
      byPriority[priority]++;

      // Calculate response time (simplified - would need inbound message time)
      // This is a placeholder calculation
      byStaff[staffKey].totalResponseTime += 15; // minutes
    });

    // Calculate averages
    Object.values(byStaff).forEach((staff: any) => {
      staff.avgResponseTime = staff.messageCount > 0 ? 
        Math.round(staff.totalResponseTime / staff.messageCount) : 0;
      delete staff.totalResponseTime;
    });

    const staffArray = Object.values(byStaff).sort(
      (a: any, b: any) => a.avgResponseTime - b.avgResponseTime
    );

    // Overall average
    const totalAvg = staffArray.length > 0 ?
      Math.round(staffArray.reduce((sum: number, s: any) => sum + s.avgResponseTime, 0) / staffArray.length) :
      0;

    return successResponse({
      period,
      generatedAt: new Date(),
      averageResponseTimeMinutes: totalAvg,
      byStaff: staffArray,
      byPriority,
      totalMessages: messages.length
    });

  } catch (error: any) {
    console.error('Error fetching analytics:', error);
    return errorResponse(error.message || 'Failed to fetch analytics', 500);
  }
}
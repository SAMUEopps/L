// app/api/messages/analytics/channels/route.ts

/**
 * CHANNEL EFFECTIVENESS ANALYTICS API
 * 
 * GET /api/messages/analytics/channels
 * WhatsApp vs Email vs SMS performance
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Message } from '@/lib/models/Message';

const successResponse = (data: any) => 
  NextResponse.json({ success: true, data });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   GET /api/messages/analytics/channels
 * @desc    Get channel effectiveness metrics
 * @access  Admin, Manager
 * 
 * Query Parameters:
 * - period: week | month | quarter (default: month)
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
    const period = searchParams.get('period') || 'month';

    // Calculate date range
    const now = new Date();
    let startDate = new Date();
    
    switch (period) {
      case 'week':
        startDate.setDate(startDate.getDate() - 7);
        break;
      case 'month':
        startDate.setMonth(startDate.getMonth() - 1);
        break;
      case 'quarter':
        startDate.setMonth(startDate.getMonth() - 3);
        break;
    }

    // Aggregate by channel
    const channelStats = await Message.aggregate([
      {
        $match: {
          createdAt: { $gte: startDate },
          status: { $ne: 'DRAFT' }
        }
      },
      {
        $group: {
          _id: '$external.sentVia',
          sent: { $sum: 1 },
          delivered: {
            $sum: { $cond: [{ $in: ['$status', ['DELIVERED', 'READ', 'REPLIED']] }, 1, 0] }
          },
          read: {
            $sum: { $cond: [{ $in: ['$status', ['READ', 'REPLIED']] }, 1, 0] }
          },
          failed: {
            $sum: { $cond: [{ $eq: ['$status', 'FAILED'] }, 1, 0] }
          },
          replied: {
            $sum: { $cond: [{ $eq: ['$status', 'REPLIED'] }, 1, 0] }
          }
        }
      }
    ]);

    // Format results
    const channels = ['WHATSAPP_API', 'EMAIL', 'SMS', 'IN_APP'];
    const formatted = channels.map(channel => {
      const stats = channelStats.find((s: any) => s._id === channel) || {
        sent: 0, delivered: 0, read: 0, failed: 0, replied: 0
      };

      return {
        channel,
        sent: stats.sent,
        delivered: stats.delivered,
        read: stats.read,
        failed: stats.failed,
        replied: stats.replied,
        deliveryRate: stats.sent > 0 ? Math.round((stats.delivered / stats.sent) * 100) : 0,
        readRate: stats.delivered > 0 ? Math.round((stats.read / stats.delivered) * 100) : 0,
        replyRate: stats.read > 0 ? Math.round((stats.replied / stats.read) * 100) : 0
      };
    });

    // Calculate totals
    const totals = formatted.reduce((acc, c) => ({
      sent: acc.sent + c.sent,
      delivered: acc.delivered + c.delivered,
      read: acc.read + c.read,
      failed: acc.failed + c.failed
    }), { sent: 0, delivered: 0, read: 0, failed: 0 });

    return successResponse({
      period,
      generatedAt: new Date(),
      channels: formatted,
      summary: {
        ...totals,
        overallDeliveryRate: totals.sent > 0 ? Math.round((totals.delivered / totals.sent) * 100) : 0,
        overallReadRate: totals.delivered > 0 ? Math.round((totals.read / totals.delivered) * 100) : 0
      }
    });

  } catch (error: any) {
    console.error('Error fetching channel analytics:', error);
    return errorResponse(error.message || 'Failed to fetch analytics', 500);
  }
}
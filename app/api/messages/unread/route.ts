// app/api/messages/unread/route.ts

/**
 * UNREAD COUNTS API
 * 
 * GET /api/messages/unread
 * Get unread message counts for dashboard
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { MessageThread } from '@/lib/models/Message';
import { Types } from 'mongoose';

const successResponse = (data: any) => 
  NextResponse.json({ success: true, data });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   GET /api/messages/unread
 * @desc    Get unread counts for current user
 * @access  Any authenticated staff
 * 
 * Query Parameters:
 * - threadType: Filter by type
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const userId = new Types.ObjectId(session.user.id);
    const { searchParams } = new URL(request.url);
    const threadType = searchParams.get('threadType');

    // Build query
    const query: any = {
      'participants.participantId': userId,
      'participants.isActive': true,
      isArchived: false
    };

    if (threadType) query.threadType = threadType;

    const threads = await MessageThread.find(query).lean();

    // Calculate counts
    let totalUnread = 0;
    const byType: Record<string, number> = {};
    let urgentCount = 0;
    let actionRequired = 0;

    threads.forEach(thread => {
      const participant = thread.participants.find(
        (p: any) => p.participantId.toString() === userId.toString()
      );
      
      const isUnread = !participant?.readAt || 
        new Date(participant.readAt) < new Date(thread.lastMessageAt);

      if (isUnread) {
        totalUnread++;
        
        const type = thread.threadType;
        byType[type] = (byType[type] || 0) + 1;

        if (thread.businessContext?.priority === 'URGENT') {
          urgentCount++;
        }

        if (thread.businessContext?.requiresAction) {
          actionRequired++;
        }
      }
    });

    return successResponse({
      total: totalUnread,
      byType,
      urgent: urgentCount,
      actionRequired,
      lastUpdated: new Date()
    });

  } catch (error: any) {
    console.error('Error fetching unread counts:', error);
    return errorResponse(error.message || 'Failed to fetch counts', 500);
  }
}
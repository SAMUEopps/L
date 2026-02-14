// app/api/messages/threads/[id]/read/route.ts

/**
 * MARK THREAD READ API
 * 
 * POST /api/messages/threads/[id]/read
 * Mark all messages in thread as read for current user
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { MessageThread, Message } from '@/lib/models/Message';
import { Types } from 'mongoose';

const successResponse = (data: any) => 
  NextResponse.json({ success: true, data });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

interface RouteParams {
  params: { id: string };
}

/**
 * @route   POST /api/messages/threads/[id]/read
 * @desc    Mark thread as read for current user
 * @access  Thread participants
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { id } = params;
    const userId = new Types.ObjectId(session.user.id);

    if (!Types.ObjectId.isValid(id)) {
      return errorResponse('Invalid thread ID', 400);
    }

    const thread = await MessageThread.findById(id);
    if (!thread) {
      return errorResponse('Thread not found', 404);
    }

    // Check if participant
    const isParticipant = thread.participants.some(
      p => p.participantId.toString() === userId.toString()
    );

    if (!isParticipant) {
      return errorResponse('Access denied', 403);
    }

    const now = new Date();

    // Mark thread read for this participant
    await MessageThread.findOneAndUpdate(
      {
        _id: id,
        'participants.participantId': userId
      },
      {
        $set: {
          'participants.$.readAt': now,
          updatedAt: now
        }
      }
    );

    // Mark all messages as read by this user
    await Message.updateMany(
      {
        thread: new Types.ObjectId(id),
        'from.id': { $ne: userId }, // Don't mark own messages
        readBy: { $ne: userId }
      },
      {
        $addToSet: { readBy: userId },
        $set: { readAt: now, status: 'READ' }
      }
    );

    // Emit read receipt (would use WebSocket in production)
    console.log(`[READ RECEIPT] User ${userId} read thread ${id}`);

    return successResponse({
      message: 'Thread marked as read',
      threadId: id,
      readAt: now
    });

  } catch (error: any) {
    console.error('Error marking thread read:', error);
    return errorResponse(error.message || 'Failed to mark as read', 500);
  }
}
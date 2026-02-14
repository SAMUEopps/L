// app/api/messages/[id]/retry/route.ts

/**
 * MESSAGE RETRY API
 * 
 * POST /api/messages/[id]/retry
 * Resend failed message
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

interface RouteParams {
  params: { id: string };
}

/**
 * @route   POST /api/messages/[id]/retry
 * @desc    Retry sending failed message
 * @access  Message creator or Admin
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
      return errorResponse('Invalid message ID', 400);
    }

    const message = await Message.findById(id);
    if (!message) {
      return errorResponse('Message not found', 404);
    }

    // Check permissions
    const userId = session.user.id;
    const isCreator = message.createdBy?.toString() === userId;
    const isAdmin = session.user.role === 'admin';

    if (!isCreator && !isAdmin) {
      return errorResponse('Access denied', 403);
    }

    // Only failed messages can be retried
    if (message.status !== 'FAILED') {
      return errorResponse(`Cannot retry message with status: ${message.status}`, 400);
    }

    // Check retry limit
    if (message.external.retryCount >= 3) {
      return errorResponse('Maximum retry attempts reached', 429);
    }

    // Attempt retry
    try {
      await message.retry();
      await message.save();

      return successResponse({
        message: 'Message retry initiated',
        data: {
          _id: message._id,
          status: message.status,
          retryCount: message.external.retryCount,
          sentAt: message.sentAt
        }
      });

    } catch (retryError: any) {
      return errorResponse(`Retry failed: ${retryError.message}`, 500);
    }

  } catch (error: any) {
    console.error('Error retrying message:', error);
    return errorResponse(error.message || 'Failed to retry message', 500);
  }
}
// app/api/messages/[id]/route.ts

/**
 * SINGLE MESSAGE API
 * 
 * GET    /api/messages/[id] - Get message details
 * PATCH  /api/messages/[id] - Edit draft message
 * DELETE /api/messages/[id] - Delete message
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Message, MessageThread } from '@/lib/models/Message';
import { Types } from 'mongoose';

const successResponse = (data: any) => 
  NextResponse.json({ success: true, data });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

interface RouteParams {
  params: { id: string };
}

/**
 * @route   GET /api/messages/[id]
 * @desc    Get single message with delivery status
 * @access  Thread participants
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
      return errorResponse('Invalid message ID', 400);
    }

    const message = await Message.findById(id)
      .populate('from.id', 'firstName lastName')
      .populate('readBy', 'firstName lastName')
      .populate('thread', 'subject threadType participants');

    if (!message) {
      return errorResponse('Message not found', 404);
    }

    // Check thread access
    const thread = message.thread as any;
    const userId = session.user.id;
    const isParticipant = thread.participants.some(
      (p: any) => p.participantId.toString() === userId
    );

    if (!isParticipant && session.user.role !== 'admin') {
      return errorResponse('Access denied', 403);
    }

    return successResponse({
      message: {
        _id: message._id,
        thread: {
          _id: thread._id,
          subject: thread.subject
        },
        replyTo: message.replyTo,
        replyCount: message.replyCount,
        from: {
          type: message.from.type,
          id: message.from.id,
          name: message.from.name
        },
        subject: message.subject,
        body: message.body,
        bodyType: message.bodyType,
        attachments: message.attachments,
        context: message.context,
        external: message.external,
        status: message.status,
        statusHistory: {
          sentAt: message.sentAt,
          deliveredAt: message.deliveredAt,
          readAt: message.readAt
        },
        readBy: message.readBy,
        isEdited: message.isEdited,
        editedAt: message.editedAt,
        originalBody: message.isEdited ? message.originalBody : undefined,
        createdAt: message.createdAt
      }
    });

  } catch (error: any) {
    console.error('Error fetching message:', error);
    return errorResponse(error.message || 'Failed to fetch message', 500);
  }
}

/**
 * @route   PATCH /api/messages/[id]
 * @desc    Edit message (draft only)
 * @access  Message creator (if draft)
 */
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { id } = params;
    const body = await request.json();

    if (!Types.ObjectId.isValid(id)) {
      return errorResponse('Invalid message ID', 400);
    }

    const message = await Message.findById(id);
    if (!message) {
      return errorResponse('Message not found', 404);
    }

    // Only draft messages can be edited
    if (message.status !== 'DRAFT') {
      return errorResponse('Cannot edit sent messages', 409);
    }

    // Only creator can edit
    const userId = session.user.id;
    if (message.createdBy?.toString() !== userId && session.user.role !== 'admin') {
      return errorResponse('Only message creator can edit', 403);
    }

    // Apply edits
    if (body.body !== undefined) {
      message.edit(body.body, new Types.ObjectId(userId));
    }

    if (body.attachments !== undefined) {
      message.attachments = body.attachments.map((a: any) => ({
        attachmentType: a.attachmentType,
        url: a.url,
        thumbnailUrl: a.thumbnailUrl,
        name: a.name,
        size: a.size,
        mimeType: a.mimeType,
        uploadedAt: new Date(),
        uploadedBy: new Types.ObjectId(userId)
      }));
    }

    await message.save();

    return successResponse({
      message: 'Message updated successfully',
      data: {
        _id: message._id,
        body: message.body,
        isEdited: message.isEdited,
        editedAt: message.editedAt,
        originalBody: message.originalBody
      }
    });

  } catch (error: any) {
    console.error('Error updating message:', error);
    return errorResponse(error.message || 'Failed to update message', 500);
  }
}

/**
 * @route   DELETE /api/messages/[id]
 * @desc    Delete message (draft only) or admin only
 * @access  Creator (draft) or Admin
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
      return errorResponse('Invalid message ID', 400);
    }

    const message = await Message.findById(id);
    if (!message) {
      return errorResponse('Message not found', 404);
    }

    const userId = session.user.id;
    const isAdmin = session.user.role === 'admin';
    const isCreator = message.createdBy?.toString() === userId;
    const isDraft = message.status === 'DRAFT';

    // Only allow delete if: admin, or creator of draft
    if (!isAdmin && !(isCreator && isDraft)) {
      return errorResponse('Cannot delete sent messages', 403);
    }

    // If message has replies, mark as deleted rather than remove
    if (message.replyCount > 0) {
      message.body = '[This message has been deleted]';
      message.attachments = [];
      await message.save();
      
      return successResponse({
        message: 'Message marked as deleted',
        note: 'Replies preserved'
      });
    }

    // Remove from thread stats
    await MessageThread.findByIdAndUpdate(message.thread, {
      $inc: { messageCount: -1 }
    });

    await Message.findByIdAndDelete(id);

    return successResponse({
      message: 'Message deleted successfully'
    });

  } catch (error: any) {
    console.error('Error deleting message:', error);
    return errorResponse(error.message || 'Failed to delete message', 500);
  }
}
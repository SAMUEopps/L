// app/api/messages/route.ts

/**
 * MESSAGES API
 * 
 * GET  /api/messages - List messages in thread
 * POST /api/messages - Send new message
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Message, MessageThread } from '@/lib/models/Message';
import { Types } from 'mongoose';

const successResponse = (data: any, status = 200) => 
  NextResponse.json({ success: true, data }, { status });

const errorResponse = (message: string, status = 400, details?: any) => 
  NextResponse.json({ success: false, error: message, details }, { status });

/**
 * @route   GET /api/messages
 * @desc    Get messages (requires thread parameter)
 * @access  Thread participants
 * 
 * Query Parameters:
 * - thread: Thread ID (required)
 * - before: Message ID for pagination
 * - limit: number (default: 50)
 * - includeReplies: true/false
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { searchParams } = new URL(request.url);
    const threadId = searchParams.get('thread');

    if (!threadId || !Types.ObjectId.isValid(threadId)) {
      return errorResponse('Valid thread ID required', 400);
    }

    // Verify thread access
    const thread = await MessageThread.findById(threadId);
    if (!thread) {
      return errorResponse('Thread not found', 404);
    }

    const userId = session.user.id;
    const isParticipant = thread.participants.some(
      p => p.participantId.toString() === userId
    );

    if (!isParticipant && session.user.role !== 'admin') {
      return errorResponse('Access denied', 403);
    }

    // Build query
    const query: any = { thread: new Types.ObjectId(threadId) };
    
    const before = searchParams.get('before');
    if (before && Types.ObjectId.isValid(before)) {
      query._id = { $lt: new Types.ObjectId(before) };
    }

    const limit = Math.min(parseInt(searchParams.get('limit') || '50'), 100);
    const includeReplies = searchParams.get('includeReplies') === 'true';

    // Get messages
    let messages = await Message.find(query)
      .sort({ createdAt: -1 })
      .limit(limit)
      .populate('from.id', 'firstName lastName avatar')
      .lean();

    // If including replies, fetch them for each message
    if (includeReplies) {
      const messageIds = messages.map(m => m._id.toString());
      
      const replies = await Message.find({
        replyTo: { $in: messageIds }
      })
      .sort({ createdAt: 1 })
      .populate('from.id', 'firstName lastName')
      .lean();

      // Group replies by parent
      const repliesByParent = replies.reduce((acc: any, reply: any) => {
        const parentId = reply.replyTo?.toString();
        if (!acc[parentId]) acc[parentId] = [];
        acc[parentId].push(reply);
        return acc;
      }, {});

      messages = messages.map((m: any) => ({
        ...m,
        replies: repliesByParent[m._id.toString()] || []
      }));
    }

    // Reverse to chronological order
    messages.reverse();

    return successResponse({
      thread: {
        _id: thread._id,
        subject: thread.subject,
        threadType: thread.threadType,
        businessContext: thread.businessContext
      },
      messages: messages.map((m: any) => ({
        _id: m._id,
        replyTo: m.replyTo,
        replyCount: m.replyCount,
        from: {
          type: m.from.type,
          id: m.from.id?._id || m.from.id,
          name: m.from.name,
          avatar: m.from.id?.avatar
        },
        subject: m.subject,
        body: m.body,
        bodyType: m.bodyType,
        attachments: m.attachments,
        context: m.context,
        external: m.external,
        status: m.status,
        sentAt: m.sentAt,
        deliveredAt: m.deliveredAt,
        readAt: m.readAt,
        readBy: m.readBy,
        isEdited: m.isEdited,
        editedAt: m.editedAt,
        createdAt: m.createdAt,
        replies: m.replies
      })),
      pagination: {
        hasMore: messages.length === limit,
        nextCursor: messages.length > 0 ? messages[0]._id : null
      }
    });

  } catch (error: any) {
    console.error('Error fetching messages:', error);
    return errorResponse(error.message || 'Failed to fetch messages', 500);
  }
}

/**
 * @route   POST /api/messages
 * @desc    Send new message
 * @access  Thread participants
 * 
 * Request Body:
 * {
 *   "thread": "thread-id",
 *   "replyTo": "parent-message-id", // Optional
 *   "from": {
 *     "type": "STAFF",
 *     "id": "staff-id",
 *     "name": "Jacky Wanjiku"
 *   },
 *   "subject": "Delivery Confirmation", // Optional
 *   "body": "Your order will be delivered tomorrow...",
 *   "bodyType": "TEXT",
 *   "attachments": [...],
 *   "context": {
 *     "relatedTo": "ORDER",
 *     "relatedId": "order-id",
 *     "priority": "NORMAL",
 *     "requiresAction": false
 *   },
 *   "sendVia": "WHATSAPP_API" // APP | WHATSAPP_API | EMAIL | SMS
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

    // Validation
    if (!body.thread || !Types.ObjectId.isValid(body.thread)) {
      return errorResponse('Valid thread ID required', 400);
    }

    if (!body.body || body.body.trim().length === 0) {
      return errorResponse('Message body required', 400);
    }

    const thread = await MessageThread.findById(body.thread);
    if (!thread) {
      return errorResponse('Thread not found', 404);
    }

    // Permission check
    const userId = session.user.id;
    const isParticipant = thread.participants.some(
      p => p.participantId.toString() === userId
    );

    // Allow system messages or if user is participant
    const isSystem = body.from?.type === 'SYSTEM';
    if (!isParticipant && !isSystem && session.user.role !== 'admin') {
      return errorResponse('Access denied - not a thread participant', 403);
    }

    // Validate replyTo if provided
    if (body.replyTo && Types.ObjectId.isValid(body.replyTo)) {
      const parentMessage = await Message.findById(body.replyTo);
      if (!parentMessage || parentMessage.thread.toString() !== body.thread) {
        return errorResponse('Invalid parent message', 400);
      }
    }

    // Create message
    const message = new Message({
      thread: new Types.ObjectId(body.thread),
      replyTo: body.replyTo ? new Types.ObjectId(body.replyTo) : undefined,
      from: {
        type: body.from?.type || 'STAFF',
        id: new Types.ObjectId(body.from?.id || userId),
        name: body.from?.name || session.user.name,
        phone: body.from?.phone,
        email: body.from?.email
      },
      subject: body.subject?.trim(),
      body: body.body.trim(),
      bodyType: body.bodyType || 'TEXT',
      attachments: body.attachments?.map((a: any) => ({
        attachmentType: a.attachmentType,
        url: a.url,
        thumbnailUrl: a.thumbnailUrl,
        name: a.name,
        size: a.size,
        mimeType: a.mimeType,
        uploadedAt: new Date(),
        uploadedBy: new Types.ObjectId(userId)
      })) || [],
      context: {
        relatedTo: body.context?.relatedTo || thread.businessContext?.relatedTo || 'GENERAL',
        relatedId: body.context?.relatedId ? new Types.ObjectId(body.context.relatedId) : thread.businessContext?.relatedId,
        relatedNumber: body.context?.relatedNumber || thread.businessContext?.relatedNumber,
        priority: body.context?.priority || 'NORMAL',
        requiresAction: body.context?.requiresAction || false,
        assignedTo: body.context?.assignedTo ? new Types.ObjectId(body.context.assignedTo) : undefined
      },
      external: {
        sentVia: body.sendVia || 'IN_APP',
        retryCount: 0
      },
      status: 'DRAFT',
      readBy: [],
      createdBy: new Types.ObjectId(userId)
    });

    // Save initial draft
    await message.save();

    // Send via appropriate channel
    try {
      await message.send(body.sendVia);
      await message.save();
    } catch (sendError: any) {
      message.status = 'FAILED';
      message.external.externalError = sendError.message;
      await message.save();
      console.error('Message send failed:', sendError);
    }

    // Update thread
    thread.updateLastMessage(message);
    await thread.save();

    // If replying to another message, update parent
    if (body.replyTo) {
      const parent = await Message.findById(body.replyTo);
      if (parent) {
        await parent.addReply(message);
      }
    }

    // Auto-log to Time Management if staff message
    if (message.from.type === 'STAFF') {
      // Would call TimeRecord module here
      console.log(`[TIME LOG] Staff ${message.from.name} sent message in thread ${thread._id}`);
    }

    // Notify other participants (would use WebSocket/push)
    const otherParticipants = thread.participants.filter(
      p => p.participantId.toString() !== (body.from?.id || userId)
    );
    
    for (const participant of otherParticipants) {
      console.log(`[NOTIFY] New message for participant ${participant.participantId}`);
    }

    return successResponse({
      message: 'Message sent successfully',
      data: {
        _id: message._id,
        thread: message.thread,
        from: message.from,
        body: message.body,
        status: message.status,
        sentAt: message.sentAt,
        external: message.external,
        context: message.context
      }
    }, 201);

  } catch (error: any) {
    console.error('Error sending message:', error);
    return errorResponse(error.message || 'Failed to send message', 500);
  }
}
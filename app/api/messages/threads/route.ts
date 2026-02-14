// app/api/messages/threads/route.ts

/**
 * MESSAGE THREADS API
 * 
 * GET  /api/messages/threads - List threads (inbox)
 * POST /api/messages/threads - Create new thread
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { MessageThread, Message } from '@/lib/models/Message';
import { Types } from 'mongoose';

const successResponse = (data: any, status = 200) => 
  NextResponse.json({ success: true, data }, { status });

const errorResponse = (message: string, status = 400, details?: any) => 
  NextResponse.json({ success: false, error: message, details }, { status });

/**
 * @route   GET /api/messages/threads
 * @desc    Get inbox threads with filtering
 * @access  Any authenticated staff
 * 
 * Query Parameters:
 * - threadType: INTERNAL | CLIENT | SUPPLIER | SYSTEM
 * - priority: LOW | NORMAL | HIGH | URGENT
 * - requiresAction: true/false
 * - assignedTo: Staff ID
 * - relatedTo: ORDER | INVOICE | STOCK | GENERAL
 * - relatedId: Specific entity ID
 * - search: Text search on subject
 * - isArchived: true/false (default: false)
 * - page: number (default: 1)
 * - limit: number (default: 20)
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

    // Base query: threads where user is participant
    const query: any = {
      'participants.participantId': userId,
      'participants.isActive': true
    };

    // Filters
    const threadType = searchParams.get('threadType');
    if (threadType) query.threadType = threadType;

    const priority = searchParams.get('priority');
    if (priority) query['businessContext.priority'] = priority;

    const requiresAction = searchParams.get('requiresAction');
    if (requiresAction !== null) {
      query['businessContext.requiresAction'] = requiresAction === 'true';
    }

    const assignedTo = searchParams.get('assignedTo');
    if (assignedTo) {
      query['businessContext.assignedTo'] = new Types.ObjectId(assignedTo);
    }

    const relatedTo = searchParams.get('relatedTo');
    if (relatedTo) query['businessContext.relatedTo'] = relatedTo;

    const relatedId = searchParams.get('relatedId');
    if (relatedId) {
      query['businessContext.relatedId'] = new Types.ObjectId(relatedId);
    }

    const isArchived = searchParams.get('isArchived') === 'true';
    query.isArchived = isArchived;

    // Text search on subject
    const search = searchParams.get('search');
    if (search) {
      query.$text = { $search: search };
    }

    // Pagination
    const page = parseInt(searchParams.get('page') || '1');
    const limit = Math.min(parseInt(searchParams.get('limit') || '20'), 50);
    const skip = (page - 1) * limit;

    // Execute query
    const [threads, total] = await Promise.all([
      MessageThread.find(query)
        .sort({ isPinned: -1, lastMessageAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('businessContext.assignedTo', 'firstName lastName')
        .lean(),
      MessageThread.countDocuments(query)
    ]);

    // Format with unread counts and participant info
    const formattedThreads = threads.map(thread => {
      const userParticipant = thread.participants.find(
        (p: any) => p.participantId.toString() === userId.toString()
      );
      
      const isUnread = !userParticipant?.readAt || 
        new Date(userParticipant.readAt) < new Date(thread.lastMessageAt);

      return {
        _id: thread._id,
        threadType: thread.threadType,
        subject: thread.subject,
        participants: thread.participants.map((p: any) => ({
          type: p.participantType,
          name: p.name,
          isActive: p.isActive
        })),
        businessContext: {
          ...thread.businessContext,
          assignedTo: thread.businessContext?.assignedTo ? {
            _id: (thread.businessContext.assignedTo as any)._id,
            name: `${(thread.businessContext.assignedTo as any).firstName} ${(thread.businessContext.assignedTo as any).lastName}`
          } : null
        },
        lastMessageAt: thread.lastMessageAt,
        lastMessagePreview: thread.lastMessagePreview,
        messageCount: thread.messageCount,
        unreadCount: isUnread ? 1 : 0, // Simplified - actual count would query messages
        isPinned: thread.isPinned,
        isArchived: thread.isArchived
      };
    });

    // Get summary counts
    const summary = await MessageThread.aggregate([
      {
        $match: {
          'participants.participantId': userId,
          'participants.isActive': true,
          isArchived: false
        }
      },
      {
        $group: {
          _id: null,
          totalUnread: {
            $sum: {
              $cond: [
                { $lt: ['$participants.readAt', '$lastMessageAt'] },
                1,
                0
              ]
            }
          },
          urgentCount: {
            $sum: {
              $cond: [{ $eq: ['$businessContext.priority', 'URGENT'] }, 1, 0]
            }
          },
          actionRequired: {
            $sum: {
              $cond: [{ $eq: ['$businessContext.requiresAction', true] }, 1, 0]
            }
          }
        }
      }
    ]);

    return successResponse({
      threads: formattedThreads,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      },
      summary: summary[0] || { totalUnread: 0, urgentCount: 0, actionRequired: 0 }
    });

  } catch (error: any) {
    console.error('Error fetching threads:', error);
    return errorResponse(error.message || 'Failed to fetch threads', 500);
  }
}

/**
 * @route   POST /api/messages/threads
 * @desc    Create new message thread
 * @access  Any authenticated staff
 * 
 * Request Body:
 * {
 *   "threadType": "CLIENT",
 *   "subject": "Order ORD-2024-005678 - Delivery Inquiry",
 *   "participants": [
 *     {
 *       "participantType": "CLIENT",
 *       "participantId": "client-id",
 *       "name": "Acme Corporation",
 *       "phone": "254712345678",
 *       "email": "orders@acme.co.ke"
 *     },
 *     {
 *       "participantType": "STAFF",
 *       "participantId": "staff-id",
 *       "name": "Jacky Wanjiku"
 *     }
 *   ],
 *   "businessContext": {
 *     "relatedTo": "ORDER",
 *     "relatedId": "order-id",
 *     "relatedNumber": "ORD-2024-005678",
 *     "priority": "HIGH",
 *     "requiresAction": true,
 *     "actionBy": "2024-01-20T18:00:00.000Z",
 *     "assignedTo": "staff-id",
 *     "tags": ["delivery", "urgent"]
 *   }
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
    if (!body.threadType || !['INTERNAL', 'CLIENT', 'SUPPLIER', 'SYSTEM'].includes(body.threadType)) {
      return errorResponse('Valid thread type required', 400);
    }

    if (!body.participants || !Array.isArray(body.participants) || body.participants.length < 2) {
      return errorResponse('At least 2 participants required', 400);
    }

    // Check for existing thread on same context (smart reuse)
    if (body.businessContext?.relatedTo && body.businessContext?.relatedId) {
      const existingThread = await MessageThread.findOne({
        threadType: body.threadType,
        'businessContext.relatedTo': body.businessContext.relatedTo,
        'businessContext.relatedId': new Types.ObjectId(body.businessContext.relatedId),
        isArchived: false
      });

      if (existingThread) {
        // Add any new participants to existing thread
        const newParticipants = body.participants.filter((p: any) => 
          !existingThread.participants.some(
            ep => ep.participantId.toString() === p.participantId
          )
        );

        newParticipants.forEach((p: any) => {
          existingThread.addParticipant({
            participantType: p.participantType,
            participantId: new Types.ObjectId(p.participantId),
            name: p.name,
            phone: p.phone,
            email: p.email
          });
        });

        if (newParticipants.length > 0) {
          await existingThread.save();
        }

        return successResponse({
          message: 'Existing thread found',
          thread: existingThread,
          isExisting: true
        }, 200);
      }
    }

    // Create new thread
    const thread = new MessageThread({
      threadType: body.threadType,
      subject: body.subject?.trim(),
      participants: body.participants.map((p: any) => ({
        participantType: p.participantType,
        participantId: new Types.ObjectId(p.participantId),
        name: p.name,
        phone: p.phone,
        email: p.email,
        avatar: p.avatar,
        isActive: true,
        joinedAt: new Date()
      })),
      businessContext: body.businessContext ? {
        relatedTo: body.businessContext.relatedTo,
        relatedId: body.businessContext.relatedId ? new Types.ObjectId(body.businessContext.relatedId) : undefined,
        relatedNumber: body.businessContext.relatedNumber,
        priority: body.businessContext.priority || 'NORMAL',
        requiresAction: body.businessContext.requiresAction || false,
        actionBy: body.businessContext.actionBy ? new Date(body.businessContext.actionBy) : undefined,
        assignedTo: body.businessContext.assignedTo ? new Types.ObjectId(body.businessContext.assignedTo) : undefined,
        tags: body.businessContext.tags || []
      } : undefined,
      lastMessageAt: new Date(),
      messageCount: 0,
      unreadCount: 0,
      isPinned: false,
      isArchived: false
    });

    await thread.save();

    // Notify assigned staff if urgent
    if (thread.businessContext?.priority === 'URGENT' && thread.businessContext?.assignedTo) {
      // Would trigger push notification here
      console.log(`[URGENT] Thread assigned to ${thread.businessContext.assignedTo}`);
    }

    return successResponse({
      message: 'Thread created successfully',
      thread: {
        _id: thread._id,
        threadType: thread.threadType,
        subject: thread.subject,
        participants: thread.participants,
        businessContext: thread.businessContext,
        lastMessageAt: thread.lastMessageAt,
        messageCount: thread.messageCount
      }
    }, 201);

  } catch (error: any) {
    console.error('Error creating thread:', error);
    return errorResponse(error.message || 'Failed to create thread', 500);
  }
}
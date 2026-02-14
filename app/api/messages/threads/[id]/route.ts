// app/api/messages/threads/[id]/route.ts

/**
 * SINGLE THREAD API
 * 
 * GET    /api/messages/threads/[id] - Get thread details
 * PATCH  /api/messages/threads/[id] - Update thread
 * DELETE /api/messages/threads/[id] - Archive thread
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

interface RouteParams {
  params: { id: string };
}

/**
 * @route   GET /api/messages/threads/[id]
 * @desc    Get thread details with recent messages
 * @access  Thread participants only
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { id } = params;
    const { searchParams } = new URL(request.url);
    
    if (!Types.ObjectId.isValid(id)) {
      return errorResponse('Invalid thread ID', 400);
    }

    const thread = await MessageThread.findById(id)
      .populate('businessContext.assignedTo', 'firstName lastName')
      .populate('participants.participantId', 'firstName lastName email phone')
      .lean();

    if (!thread) {
      return errorResponse('Thread not found', 404);
    }

    // Check if user is participant
    const userId = session.user.id;
    const isParticipant = thread.participants.some(
      (p: any) => p.participantId._id?.toString() === userId || p.participantId.toString() === userId
    );

    if (!isParticipant && session.user.role !== 'admin') {
      return errorResponse('Access denied - not a participant', 403);
    }

    // Get recent messages
    const messageLimit = parseInt(searchParams.get('messageLimit') || '50');
    const { Message } = await import('@/lib/models/Message');
    
    const messages = await Message.find({ thread: new Types.ObjectId(id) })
      .sort({ createdAt: -1 })
      .limit(messageLimit)
      .populate('from.id', 'firstName lastName')
      .lean();

    // Mark thread as read for this user
    await MessageThread.findOneAndUpdate(
      { 
        _id: id,
        'participants.participantId': new Types.ObjectId(userId)
      },
      { 
        $set: { 'participants.$.readAt': new Date() }
      }
    );

    return successResponse({
      thread: {
        ...thread,
        participants: thread.participants.map((p: any) => ({
          ...p,
          participantId: p.participantId._id || p.participantId
        }))
      },
      messages: messages.reverse().map((m: any) => ({
        _id: m._id,
        from: {
          type: m.from.type,
          name: m.from.name,
          id: m.from.id?._id || m.from.id
        },
        body: m.body,
        bodyType: m.bodyType,
        attachments: m.attachments,
        context: m.context,
        status: m.status,
        sentAt: m.sentAt,
        deliveredAt: m.deliveredAt,
        readAt: m.readAt,
        external: m.external,
        createdAt: m.createdAt,
        isEdited: m.isEdited,
        editedAt: m.editedAt
      })),
      pagination: {
        totalMessages: await Message.countDocuments({ thread: id }),
        returned: messages.length
      }
    });

  } catch (error: any) {
    console.error('Error fetching thread:', error);
    return errorResponse(error.message || 'Failed to fetch thread', 500);
  }
}

/**
 * @route   PATCH /api/messages/threads/[id]
 * @desc    Update thread context, priority, assignment
 * @access  Admin, assigned staff, or participants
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
      return errorResponse('Invalid thread ID', 400);
    }

    const thread = await MessageThread.findById(id);
    if (!thread) {
      return errorResponse('Thread not found', 404);
    }

    // Permission check
    const userId = session.user.id;
    const isParticipant = thread.participants.some(
      p => p.participantId.toString() === userId
    );
    const isAdmin = session.user.role === 'admin';
    const isAssigned = thread.businessContext?.assignedTo?.toString() === userId;

    if (!isParticipant && !isAdmin && !isAssigned) {
      return errorResponse('Access denied', 403);
    }

    const updates: any = {};
    const auditLog: string[] = [];

    // Update business context
    if (body.businessContext) {
      const ctx = body.businessContext;
      
      if (ctx.priority && ctx.priority !== thread.businessContext?.priority) {
        updates['businessContext.priority'] = ctx.priority;
        auditLog.push(`Priority changed to ${ctx.priority}`);
      }

      if (ctx.requiresAction !== undefined && ctx.requiresAction !== thread.businessContext?.requiresAction) {
        updates['businessContext.requiresAction'] = ctx.requiresAction;
        auditLog.push(ctx.requiresAction ? 'Marked as requiring action' : 'Action requirement removed');
      }

      if (ctx.actionBy) {
        updates['businessContext.actionBy'] = new Date(ctx.actionBy);
      }

      if (ctx.assignedTo && ctx.assignedTo !== thread.businessContext?.assignedTo?.toString()) {
        updates['businessContext.assignedTo'] = new Types.ObjectId(ctx.assignedTo);
        auditLog.push(`Reassigned to staff ${ctx.assignedTo}`);
        
        // Notify new assignee
        console.log(`[NOTIFY] Thread assigned to ${ctx.assignedTo}`);
      }

      if (ctx.tags) {
        updates['businessContext.tags'] = ctx.tags;
      }

      if (ctx.actionTaken) {
        updates['businessContext.actionTaken'] = ctx.actionTaken;
        updates['businessContext.actionTakenAt'] = new Date();
        updates['businessContext.requiresAction'] = false;
        auditLog.push(`Action taken: ${ctx.actionTaken}`);
      }
    }

    // Update subject
    if (body.subject !== undefined) {
      updates.subject = body.subject.trim();
      auditLog.push('Subject updated');
    }

    // Pin/unpin
    if (body.isPinned !== undefined && body.isPinned !== thread.isPinned) {
      updates.isPinned = body.isPinned;
      auditLog.push(body.isPinned ? 'Thread pinned' : 'Thread unpinned');
    }

    // Archive/unarchive
    if (body.isArchived !== undefined && body.isArchived !== thread.isArchived) {
      updates.isArchived = body.isArchived;
      auditLog.push(body.isArchived ? 'Thread archived' : 'Thread restored');
    }

    // Add participants
    if (body.addParticipants && Array.isArray(body.addParticipants)) {
      body.addParticipants.forEach((p: any) => {
        const exists = thread.participants.some(
          ep => ep.participantId.toString() === p.participantId
        );
        if (!exists) {
          thread.addParticipant({
            participantType: p.participantType,
            participantId: new Types.ObjectId(p.participantId),
            name: p.name,
            phone: p.phone,
            email: p.email
          });
        }
      });
    }

    if (Object.keys(updates).length > 0) {
      updates.updatedAt = new Date();
      await MessageThread.findByIdAndUpdate(id, { $set: updates });
    }

    await thread.save();

    return successResponse({
      message: 'Thread updated successfully',
      changes: auditLog,
      thread: await MessageThread.findById(id).lean()
    });

  } catch (error: any) {
    console.error('Error updating thread:', error);
    return errorResponse(error.message || 'Failed to update thread', 500);
  }
}

/**
 * @route   DELETE /api/messages/threads/[id]
 * @desc    Soft delete (archive) thread
 * @access  Admin only for hard delete, participants can archive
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
      return errorResponse('Invalid thread ID', 400);
    }

    const thread = await MessageThread.findById(id);
    if (!thread) {
      return errorResponse('Thread not found', 404);
    }

    // Only admin can hard delete, others can only archive
    const hardDelete = request.headers.get('x-hard-delete') === 'true';
    
    if (hardDelete && session.user.role !== 'admin') {
      return errorResponse('Admin access required for hard delete', 403);
    }

    if (hardDelete) {
      await MessageThread.findByIdAndDelete(id);
      // Also delete all messages
      const { Message } = await import('@/lib/models/Message');
      await Message.deleteMany({ thread: new Types.ObjectId(id) });
      
      return successResponse({ message: 'Thread permanently deleted' });
    }

    // Soft delete (archive)
    thread.isArchived = true;
    thread.updatedAt = new Date();
    await thread.save();

    return successResponse({
      message: 'Thread archived successfully',
      threadId: id
    });

  } catch (error: any) {
    console.error('Error deleting thread:', error);
    return errorResponse(error.message || 'Failed to delete thread', 500);
  }
}
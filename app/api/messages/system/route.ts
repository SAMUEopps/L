// app/api/messages/system/route.ts

/**
 * SYSTEM NOTIFICATIONS API
 * 
 * POST /api/messages/system
 * Create automated system notifications
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Message } from '@/lib/models/Message';
import { Types } from 'mongoose';

const successResponse = (data: any, status = 200) => 
  NextResponse.json({ success: true, data }, { status });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   POST /api/messages/system
 * @desc    Create system notification
 * @access  System (internal) or Admin
 * 
 * Request Body:
 * {
 *   "title": "Low Stock Alert",
 *   "body": "Product SKU-123 is below reorder level",
 *   "context": {
 *     "relatedTo": "STOCK",
 *     "relatedId": "product-id",
 *     "relatedNumber": "SKU-123",
 *     "priority": "HIGH",
 *     "requiresAction": true
 *   },
 *   "recipients": ["staff-id-1", "staff-id-2"],
 *   "actionBy": "2024-01-20T18:00:00.000Z"
 * }
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    // Verify authentication (system or admin)
    const session = await getServerSession(authOptions);
    const apiKey = request.headers.get('x-api-key');
    const isSystem = apiKey === process.env.INTERNAL_API_KEY;
    const isAdmin = session?.user?.role === 'admin';

    if (!isSystem && !isAdmin) {
      return errorResponse('Unauthorized', 401);
    }

    const body = await request.json();

    // Validation
    if (!body.title || !body.body) {
      return errorResponse('Title and body required', 400);
    }

    if (!body.context?.relatedTo) {
      return errorResponse('Business context required', 400);
    }

    if (!body.recipients || !Array.isArray(body.recipients) || body.recipients.length === 0) {
      return errorResponse('At least one recipient required', 400);
    }

    // Create notification using model method
    const message = await Message.createSystemNotification(
      body.title,
      body.body,
      {
        relatedTo: body.context.relatedTo,
        relatedId: new Types.ObjectId(body.context.relatedId),
        relatedNumber: body.context.relatedNumber,
        priority: body.context.priority || 'NORMAL',
        requiresAction: body.context.requiresAction || false
      },
      body.recipients.map((id: string) => new Types.ObjectId(id))
    );

    // Update with action deadline if provided
    if (body.actionBy) {
      await Message.findByIdAndUpdate(message._id, {
        'context.actionBy': new Date(body.actionBy)
      });
    }

    return successResponse({
      message: 'System notification created',
      notification: {
        _id: message._id,
        title: body.title,
        body: body.body,
        context: message.context,
        recipients: body.recipients,
        createdAt: message.createdAt
      }
    }, 201);

  } catch (error: any) {
    console.error('Error creating system notification:', error);
    return errorResponse(error.message || 'Failed to create notification', 500);
  }
}
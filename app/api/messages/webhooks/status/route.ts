// app/api/messages/webhooks/status/route.ts

/**
 * MESSAGE STATUS WEBHOOK API
 * 
 * POST /api/messages/webhooks/status
 * Delivery status callbacks from WhatsApp/Email providers
 */

import { NextRequest, NextResponse } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { Message } from '@/lib/models/Message';

const successResponse = (data: any) => 
  NextResponse.json({ success: true, data });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   POST /api/messages/webhooks/status
 * @desc    Update message delivery status
 * @access  WhatsApp/Email providers
 * 
 * Request Body:
 * {
 *   "messageId": "wamid.HBg...",
 *   "status": "delivered", // delivered | read | failed
 *   "timestamp": "2024-01-20T10:36:00.000Z",
 *   "errorCode": "123", // For failures
 *   "errorMessage": "Invalid phone number"
 * }
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const body = await request.json();

    const { messageId, status, timestamp, errorCode, errorMessage } = body;

    if (!messageId || !status) {
      return errorResponse('MessageId and status required', 400);
    }

    // Find message by external ID
    const message = await Message.findOne({
      $or: [
        { 'external.whatsappMessageId': messageId },
        { 'external.emailMessageId': messageId },
        { 'external.smsMessageId': messageId }
      ]
    });

    if (!message) {
      return errorResponse('Message not found', 404);
    }

    const statusTime = timestamp ? new Date(timestamp) : new Date();

    // Update based on status
    switch (status.toLowerCase()) {
      case 'delivered':
      case 'delivery':
        message.markDelivered();
        message.deliveredAt = statusTime;
        break;
        
      case 'read':
      case 'opened':
        message.status = 'READ';
        message.readAt = statusTime;
        break;
        
      case 'failed':
      case 'undelivered':
      case 'bounce':
        message.status = 'FAILED';
        message.external.externalStatus = status;
        message.external.externalError = errorMessage || 'Delivery failed';
        
        // Alert staff of failure
        console.log(`[ALERT] Message ${message._id} failed: ${errorMessage}`);
        break;
        
      case 'sent':
        message.status = 'SENT';
        message.sentAt = statusTime;
        break;
        
      default:
        message.external.externalStatus = status;
    }

    await message.save();

    return successResponse({
      message: 'Status updated',
      messageId: message._id,
      status: message.status,
      updatedAt: statusTime
    });

  } catch (error: any) {
    console.error('Error updating message status:', error);
    return errorResponse(error.message || 'Update failed', 500);
  }
}
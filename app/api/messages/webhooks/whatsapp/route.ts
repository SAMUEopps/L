// app/api/messages/webhooks/whatsapp/route.ts

/**
 * WHATSAPP WEBHOOK API
 * 
 * POST /api/messages/webhooks/whatsapp
 * Incoming messages from WhatsApp Business API
 */

import { NextRequest, NextResponse } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { Message, MessageThread } from '@/lib/models/Message';
import { Client } from '@/lib/models/Client';
import { Types } from 'mongoose';

const successResponse = (data: any) => 
  NextResponse.json({ success: true, data });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   POST /api/messages/webhooks/whatsapp
 * @desc    Receive incoming WhatsApp messages
 * @access  WhatsApp API (validated by signature)
 * 
 * Request Body (from WhatsApp provider):
 * {
 *   "From": "whatsapp:+254712345678",
 *   "Body": "When will my order arrive?",
 *   "MessageSid": "SM123456789",
 *   "ProfileName": "John Doe",
 *   "MediaUrl0": "https://..." // Optional media
 * }
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    // Validate webhook signature (implement based on your provider)
    const signature = request.headers.get('x-twilio-signature');
    // TODO: Validate signature against Twilio auth token

    const body = await request.json();

    // Extract phone number
    const fromPhone = body.From?.replace('whatsapp:', '').trim();
    if (!fromPhone) {
      return errorResponse('Missing sender phone', 400);
    }

    // Normalize phone
    const normalizedPhone = normalizePhone(fromPhone);

    // Find client by phone
    const client = await Client.findOne({
      'phones.number': { $in: [normalizedPhone, fromPhone] }
    });

    if (!client) {
      // Log unknown sender but don't create client automatically
      console.log(`[WHATSAPP] Message from unknown number: ${normalizedPhone}`);
      
      // Could create lead or notify admin
      return successResponse({
        message: 'Sender not recognized',
        action: 'logged_for_review'
      });
    }

    // Extract message content
    const messageBody = body.Body || '';
    const mediaUrls = extractMediaUrls(body);

    // Auto-detect context using NLP/keywords
    const detectedContext = detectContext(messageBody);

    // Find or create thread
    let thread;
    
    if (detectedContext.relatedTo && detectedContext.relatedId) {
      // Try to find existing thread for this context
      thread = await MessageThread.findOne({
        threadType: 'CLIENT',
        'businessContext.relatedTo': detectedContext.relatedTo,
        'businessContext.relatedId': detectedContext.relatedId,
        isArchived: false
      });
    }

    if (!thread) {
      // Create new thread
      thread = new MessageThread({
        threadType: 'CLIENT',
        subject: `WhatsApp: ${client.name}`,
        participants: [{
          participantType: 'CLIENT',
          participantId: client._id,
          name: client.name,
          phone: normalizedPhone,
          isActive: true,
          joinedAt: new Date()
        }],
        businessContext: {
          relatedTo: detectedContext.relatedTo || 'CLIENT',
          relatedId: detectedContext.relatedId || client._id,
          relatedNumber: detectedContext.relatedNumber || client.clientNumber,
          priority: 'NORMAL',
          requiresAction: true,
          assignedTo: client.assignedTo
        },
        lastMessageAt: new Date(),
        messageCount: 0
      });
      await thread.save();
    }

    // Create message
    const message = new Message({
      thread: thread._id,
      from: {
        type: 'WHATSAPP_API',
        id: client._id,
        name: body.ProfileName || client.name,
        phone: normalizedPhone
      },
      body: messageBody,
      bodyType: 'TEXT',
      attachments: mediaUrls.map((url: string) => ({
        attachmentType: 'IMAGE',
        url,
        name: 'whatsapp-media',
        size: 0,
        mimeType: 'image/jpeg',
        uploadedAt: new Date(),
        uploadedBy: new Types.ObjectId('000000000000000000000000')
      })),
      context: {
        relatedTo: detectedContext.relatedTo || 'CLIENT',
        relatedId: detectedContext.relatedId || client._id,
        relatedNumber: detectedContext.relatedNumber || client.clientNumber,
        priority: detectedContext.priority || 'NORMAL',
        requiresAction: true
      },
      external: {
        whatsappMessageId: body.MessageSid || body.SmsMessageSid,
        whatsappPhoneNumber: normalizedPhone,
        sentVia: 'WHATSAPP_API',
        retryCount: 0
      },
      status: 'DELIVERED', // Already delivered via WhatsApp
      deliveredAt: new Date(),
      readBy: []
    });

    await message.save();

    // Update thread
    thread.updateLastMessage(message);
    await thread.save();

    // Log to client communication history
    await client.logCommunication(
      'WHATSAPP',
      'INBOUND',
      messageBody.substring(0, 200),
      client.assignedTo || new Types.ObjectId('000000000000000000000000'),
      {
        relatedTo: detectedContext.relatedTo === 'ORDER' ? 'ORDER' : 'GENERAL',
        relatedId: detectedContext.relatedId,
        outcome: 'Auto-processed via WhatsApp'
      }
    );

    // Notify assigned staff via WebSocket/push
    if (client.assignedTo) {
      console.log(`[NOTIFY] New WhatsApp message for staff ${client.assignedTo}`);
    }

    // Auto-reply for common queries (optional)
    const autoReply = generateAutoReply(messageBody, detectedContext);
    if (autoReply) {
      // Would send auto-reply here
      console.log(`[AUTO-REPLY] ${autoReply}`);
    }

    return successResponse({
      message: 'WhatsApp message processed',
      threadId: thread._id,
      messageId: message._id,
      client: {
        _id: client._id,
        name: client.name,
        clientNumber: client.clientNumber
      },
      detectedContext
    });

  } catch (error: any) {
    console.error('Error processing WhatsApp webhook:', error);
    return errorResponse(error.message || 'Processing failed', 500);
  }
}

// Helper functions
function normalizePhone(phone: string): string {
  const cleaned = phone.replace(/\s/g, '').replace(/[^\d+]/g, '');
  if (cleaned.startsWith('+254')) return cleaned;
  if (cleaned.startsWith('0')) return '+254' + cleaned.substring(1);
  return cleaned;
}

function extractMediaUrls(body: any): string[] {
  const urls: string[] = [];
  for (let i = 0; i < 10; i++) {
    if (body[`MediaUrl${i}`]) {
      urls.push(body[`MediaUrl${i}`]);
    }
  }
  return urls;
}

function detectContext(body: string): {
  relatedTo?: string;
  relatedId?: Types.ObjectId;
  relatedNumber?: string;
  priority?: string;
} {
  const lower = body.toLowerCase();
  const result: any = {};

  // Detect order references
  const orderMatch = body.match(/(?:order|ord)[\s#-]*([A-Z0-9-]+)/i);
  if (orderMatch) {
    result.relatedTo = 'ORDER';
    result.relatedNumber = orderMatch[1];
    // Would lookup order ID from number
  }

  // Detect invoice references
  const invoiceMatch = body.match(/(?:invoice|inv)[\s#-]*([A-Z0-9-]+)/i);
  if (invoiceMatch) {
    result.relatedTo = 'INVOICE';
    result.relatedNumber = invoiceMatch[1];
  }

  // Detect urgency
  if (lower.includes('urgent') || lower.includes('asap') || lower.includes('emergency')) {
    result.priority = 'URGENT';
  } else if (lower.includes('important') || lower.includes('quickly')) {
    result.priority = 'HIGH';
  }

  return result;
}

function generateAutoReply(body: string, context: any): string | null {
  const lower = body.toLowerCase();
  
  if (lower.includes('hello') || lower.includes('hi')) {
    return 'Hello! Thanks for messaging Malex Office Solutions. How can we help you today?';
  }
  
  if (lower.includes('hours') || lower.includes('open')) {
    return 'Our business hours are Monday-Friday 8am-6pm, Saturday 9am-1pm. We are closed on Sundays.';
  }
  
  if (lower.includes('location') || lower.includes('address')) {
    return 'We are located at 123 Mombasa Road, Nairobi. You can also reach us at info@malex.co.ke';
  }

  return null;
}
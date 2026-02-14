// app/api/messages/webhooks/email/route.ts

/**
 * EMAIL WEBHOOK API
 * 
 * POST /api/messages/webhooks/email
 * Incoming emails from email service provider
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
 * @route   POST /api/messages/webhooks/email
 * @desc    Receive incoming emails
 * @access  Email service provider (SendGrid, AWS SES, etc.)
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    // Validate webhook
    // const signature = request.headers.get('x-sendgrid-signature');
    // TODO: Validate

    const body = await request.json();

    // Extract email data (format varies by provider)
    const fromEmail = body.from || body.envelope?.from;
    const toEmail = body.to || body.envelope?.to;
    const subject = body.subject || '(No subject)';
    const textBody = body.text || body.body || '';
    const htmlBody = body.html || '';
    const attachments = body.attachments || [];

    if (!fromEmail) {
      return errorResponse('Missing sender email', 400);
    }

    // Find client by email
    const client = await Client.findOne({
      emails: { $in: [fromEmail.toLowerCase()] }
    });

    if (!client) {
      console.log(`[EMAIL] Message from unknown email: ${fromEmail}`);
      return successResponse({
        message: 'Sender not recognized',
        action: 'logged_for_review'
      });
    }

    // Parse subject for context
    const context = parseEmailSubject(subject);

    // Find or create thread
    let thread = await MessageThread.findOne({
      threadType: 'CLIENT',
      'businessContext.relatedTo': context.relatedTo || 'CLIENT',
      'businessContext.relatedId': context.relatedId || client._id,
      isArchived: false
    });

    if (!thread) {
      thread = new MessageThread({
        threadType: 'CLIENT',
        subject: subject,
        participants: [{
          participantType: 'CLIENT',
          participantId: client._id,
          name: client.name,
          email: fromEmail,
          isActive: true,
          joinedAt: new Date()
        }],
        businessContext: {
          relatedTo: context.relatedTo || 'CLIENT',
          relatedId: context.relatedId || client._id,
          relatedNumber: context.relatedNumber || client.clientNumber,
          priority: 'NORMAL',
          requiresAction: true,
          assignedTo: client.assignedTo
        }
      });
      await thread.save();
    }

    // Create message
    const message = new Message({
      thread: thread._id,
      from: {
        type: 'EMAIL_GATEWAY',
        id: client._id,
        name: client.name,
        email: fromEmail
      },
      subject: subject,
      body: textBody || htmlBody,
      bodyType: htmlBody ? 'HTML' : 'TEXT',
      attachments: attachments.map((a: any) => ({
        attachmentType: getAttachmentType(a.contentType),
        url: a.url || a.downloadUrl,
        name: a.filename || 'attachment',
        size: a.size || 0,
        mimeType: a.contentType || 'application/octet-stream',
        uploadedAt: new Date(),
        uploadedBy: new Types.ObjectId('000000000000000000000000')
      })),
      context: {
        relatedTo: context.relatedTo || 'CLIENT',
        relatedId: context.relatedId || client._id,
        relatedNumber: context.relatedNumber || client.clientNumber,
        priority: 'NORMAL',
        requiresAction: true
      },
      external: {
        emailMessageId: body.messageId || body['message-id'],
        emailThreadId: body.threadId || body['thread-id'],
        sentVia: 'EMAIL',
        retryCount: 0
      },
      status: 'DELIVERED',
      deliveredAt: new Date()
    });

    await message.save();

    // Update thread
    thread.updateLastMessage(message);
    await thread.save();

    // Log to client history
    await client.logCommunication(
      'EMAIL',
      'INBOUND',
      `Email: ${subject}`,
      client.assignedTo || new Types.ObjectId('000000000000000000000000'),
      {
        relatedTo: context.relatedTo === 'ORDER' ? 'ORDER' : 'GENERAL',
        relatedId: context.relatedId
      }
    );

    return successResponse({
      message: 'Email processed',
      threadId: thread._id,
      messageId: message._id
    });

  } catch (error: any) {
    console.error('Error processing email webhook:', error);
    return errorResponse(error.message || 'Processing failed', 500);
  }
}

function parseEmailSubject(subject: string): any {
  const result: any = {};
  
  // Look for order/invoice references
  const orderMatch = subject.match(/(?:order|ord)[\s#-]*([A-Z0-9-]+)/i);
  if (orderMatch) {
    result.relatedTo = 'ORDER';
    result.relatedNumber = orderMatch[1];
  }
  
  const invoiceMatch = subject.match(/(?:invoice|inv)[\s#-]*([A-Z0-9-]+)/i);
  if (invoiceMatch) {
    result.relatedTo = 'INVOICE';
    result.relatedNumber = invoiceMatch[1];
  }
  
  return result;
}

function getAttachmentType(mimeType: string): string {
  if (mimeType?.startsWith('image/')) return 'IMAGE';
  if (mimeType?.includes('pdf')) return 'PDF';
  if (mimeType?.includes('spreadsheet') || mimeType?.includes('excel') || mimeType?.includes('csv')) return 'SPREADSHEET';
  return 'DOCUMENT';
}
// app/api/documents/[documentNumber]/email/route.ts

/**
 * DOCUMENT EMAIL API
 * 
 * POST /api/documents/:documentNumber/email - Email document to client
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { FinancialDocument } from '@/lib/models/FinancialDocument';
import { authenticateRequest, hasPermission } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

interface RouteParams {
  params: { documentNumber: string };
}

/**
 * @route   POST /api/documents/:documentNumber/email
 * @desc    Email document PDF to client
 * @access  Jacky, George, Admin
 * 
 * @body    {
 *            to?: string,           // Override client email
 *            cc?: string[],
 *            bcc?: string[],
 *            subject?: string,      // Custom subject line
 *            message?: string,      // Custom message body
 *            includeAttachment?: boolean (default: true),
 *            scheduleSend?: string  // ISO datetime for scheduled sending
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     documentNumber: string,
 *     sentTo: string,
 *     sentAt: Date,
 *     emailCount: number,
 *     scheduled?: boolean,
 *     messageId?: string
 *   }
 * }
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const { documentNumber } = params;

    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    const doc = await FinancialDocument.findOne({ documentNumber });
    if (!doc) {
      return errors.notFound('Document');
    }

    // Check permission
    const resourceMap: any = {
      'INVOICE': 'INVOICE',
      'QUOTATION': 'QUOTATION',
      'CASH_SALE': 'CASH_SALE'
    };
    
    if (!hasPermission(auth, resourceMap[doc.documentType], 'READ')) {
      return errors.forbidden();
    }

    const body = await request.json() || {};
    const {
      to = doc.client.email,
      cc = [],
      bcc = [],
      subject,
      message,
      includeAttachment = true,
      scheduleSend
    } = body;

    if (!to) {
      return errors.badRequest('No email address available for client. Please provide "to" address.');
    }

    // Validate email
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(to)) {
      return errors.validationError('Invalid email address');
    }

    // Generate PDF if attachment requested
    let attachmentUrl = null;
    if (includeAttachment) {
      attachmentUrl = await generateDocumentPDF(doc, 'pdf', false);
    }

    // Schedule or send immediately
    let result;
    if (scheduleSend) {
      result = await scheduleEmail(doc, to, cc, bcc, subject, message, attachmentUrl, new Date(scheduleSend));
    } else {
      result = await sendEmail(doc, to, cc, bcc, subject, message, attachmentUrl);
    }

    // Update document
    doc.recordEmail();
    await doc.save();

    // Log activity
    const { Staff } = await import('@/lib/models/Staff');
    const staff = await Staff.findOne({ user: new Types.ObjectId(auth.userId) });
    if (staff) {
      await staff.logActivity('DOCUMENT_EMAILED', doc.documentType, {
        targetId: doc._id,
        targetNumber: doc.documentNumber,
        metadata: {
          to,
          scheduled: !!scheduleSend,
          hasAttachment: includeAttachment
        }
      });
    }

    return successResponse({
      documentNumber: doc.documentNumber,
      sentTo: to,
      sentAt: scheduleSend ? undefined : new Date(),
      scheduledFor: scheduleSend ? new Date(scheduleSend) : undefined,
      emailCount: doc.emailCount,
      messageId: result.messageId,
      status: scheduleSend ? 'scheduled' : 'sent'
    }, scheduleSend ? 'Email scheduled' : 'Email sent successfully');

  } catch (error) {
    console.error('Email document error:', error);
    return errors.serverError();
  }
}

async function generateDocumentPDF(doc: any, format: string, watermark: boolean): Promise<string> {
  const timestamp = Date.now();
  return `https://cdn.example.com/documents/${doc.documentNumber}_${format}_${timestamp}.pdf`;
}

async function sendEmail(
  doc: any,
  to: string,
  cc: string[],
  bcc: string[],
  customSubject: string | undefined,
  customMessage: string | undefined,
  attachmentUrl: string | null
): Promise<{ messageId: string }> {
  // TODO: Implement actual email sending via SendGrid, AWS SES, etc.
  
  const subject = customSubject || `${doc.documentType.replace('_', ' ')} from Malex Office Solutions - ${doc.documentNumber}`;
  const message = customMessage || `Please find attached your ${doc.documentType.toLowerCase().replace('_', ' ')}.`;
  
  console.log(`Sending email to ${to}: ${subject}`);
  console.log(`Attachment: ${attachmentUrl || 'None'}`);
  
  // Mock successful send
  return { messageId: `mock_${Date.now()}` };
}

async function scheduleEmail(
  doc: any,
  to: string,
  cc: string[],
  bcc: string[],
  subject: string | undefined,
  message: string | undefined,
  attachmentUrl: string | null,
  sendAt: Date
): Promise<{ messageId: string }> {
  // TODO: Implement scheduling via queue (Bull, AWS SQS, etc.)
  
  console.log(`Scheduled email for ${sendAt.toISOString()}`);
  
  return { messageId: `scheduled_${Date.now()}` };
}
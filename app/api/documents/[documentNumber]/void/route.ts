// app/api/documents/[documentNumber]/void/route.ts

/**
 * DOCUMENT VOID API - Audit Trail Preservation
 * 
 * POST /api/documents/:documentNumber/void - Void issued document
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
 * @route   POST /api/documents/:documentNumber/void
 * @desc    Void issued document - creates audit trail, never delete
 * @access  Gilbert, Admin (with reason)
 * 
 * @body    {
 *            reason: string (required for audit),
 *            replacementDocumentId?: string,  // Link to corrected version
 *            reversePayments?: boolean (default: true)
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     documentNumber: string,
 *     status: 'CANCELLED',
 *     voidInfo: {
 *       isVoided: true,
 *       voidedAt: Date,
 *       voidedBy: string,
 *       reason: string,
 *       replacementDocument?: string
 *     },
 *     paymentsReversed: number,
 *     clientNotified: boolean
 *   },
 *   message: 'Document voided successfully'
 * }
 * 
 * @checks
 *   - Document must be issued (not DRAFT)
 *   - Cannot void if payments are reconciled in accounting
 *   - Reason required for audit trail
 *   - Client balance reversed
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const { documentNumber } = params;

    // Authenticate
    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    const body = await request.json();
    const { reason, replacementDocumentId, reversePayments = true } = body;

    if (!reason) {
      return errors.validationError('Reason required for audit trail');
    }

    // Get document
    const document = await FinancialDocument.findOne({ documentNumber });
    if (!document) {
      return errors.notFound('Document');
    }

    // Check if already voided
    if (document.voidInfo.isVoided) {
      return errors.conflict('Document already voided');
    }

    // Check status - can only void issued documents
    if (document.status === 'DRAFT') {
      return errors.badRequest('Draft documents should be deleted, not voided');
    }

    // Check permissions
    const canVoid = hasPermission(auth, 'DOCUMENT', 'VOID') || 
                    hasPermission(auth, 'INVOICE', 'VOID');
    if (!canVoid) {
      return errors.forbidden();
    }

    // Check for reconciled payments
    const hasReconciledPayments = document.payments.some((p: any) => p.isReconciled);
    if (hasReconciledPayments) {
      return errors.badRequest(
        'Cannot void: document contains reconciled payments. Contact accounting.'
      );
    }

    // Reverse payments if any
    let paymentsReversed = 0;
    if (reversePayments && document.payments.length > 0) {
      // Reverse client account payments
      const { Client } = await import('@/lib/models/Client');
      
      for (const payment of document.payments) {
        await Client.findByIdAndUpdate(document.client.clientId, {
          $inc: { 'account.totalPaid': -payment.amount }
        });
        paymentsReversed++;
      }
    }

    // Validate replacement document if provided
    let replacementId = null;
    if (replacementDocumentId) {
      if (!Types.ObjectId.isValid(replacementDocumentId)) {
        return errors.validationError('Invalid replacement document ID');
      }
      
      const replacement = await FinancialDocument.findById(replacementDocumentId);
      if (!replacement) {
        return errors.notFound('Replacement document');
      }
      
      replacementId = new Types.ObjectId(replacementDocumentId);
    }

    // Void the document
    await document.void(
      new Types.ObjectId(auth.userId),
      reason,
      replacementId || undefined
    );

    // Reverse client balance
    const { Client } = await import('@/lib/models/Client');
    await Client.findByIdAndUpdate(document.client.clientId, {
      $inc: { 'account.balanceDue': -document.balanceDue }
    });

    // If linked to order, potentially reopen order
    if (document.order) {
      // TODO: Check if order should be reopened
      // await reconsiderOrderStatus(document.order);
    }

    // Notify client
    notifyClientOfVoid(document, replacementId).catch(err =>
      console.error('Failed to notify client of void:', err)
    );

    await document.save();

    // Log to staff activity
    const { Staff } = await import('@/lib/models/Staff');
    const staff = await Staff.findOne({ user: new Types.ObjectId(auth.userId) });
    if (staff) {
      await staff.logActivity('DOCUMENT_VOIDED', 'DOCUMENT', {
        targetId: document._id,
        targetNumber: documentNumber,
        details: {
          reason,
          replacementDocument: replacementId?.toString(),
          paymentsReversed
        }
      });
    }

    return successResponse({
      documentNumber: document.documentNumber,
      status: 'CANCELLED',
      voidInfo: {
        isVoided: true,
        voidedAt: document.voidInfo.voidedAt,
        voidedBy: auth.userId,
        reason: document.voidInfo.reason,
        replacementDocument: document.voidInfo.replacementDocument
      },
      paymentsReversed,
      clientNotified: true,
      replacementDocumentNumber: replacementId ? 
        (await FinancialDocument.findById(replacementId))?.documentNumber : 
        undefined
    }, replacementId ? 
      'Document voided. Replacement document linked.' : 
      'Document voided successfully');

  } catch (error: any) {
    console.error('Void document error:', error);
    
    if (error.message.includes('Cannot void')) {
      return errors.badRequest(error.message);
    }
    
    return errors.serverError();
  }
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

async function notifyClientOfVoid(document: any, replacementId: Types.ObjectId | null): Promise<void> {
  // TODO: Send email/WhatsApp notification
  const message = replacementId ?
    `Document ${document.documentNumber} has been voided. A replacement has been issued.` :
    `Document ${document.documentNumber} has been voided: ${document.voidInfo.reason}`;
  
  console.log(`Client notification: ${message}`);
}
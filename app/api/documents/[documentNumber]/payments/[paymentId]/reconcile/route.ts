// app/api/documents/[documentNumber]/payments/[paymentId]/reconcile/route.ts

/**
 * PAYMENT RECONCILIATION API
 * 
 * POST /api/documents/:documentNumber/payments/:paymentId/reconcile
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { FinancialDocument } from '@/lib/models/FinancialDocument';
import { authenticateRequest, hasPermission } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

interface RouteParams {
  params: { 
    documentNumber: string;
    paymentId: string;
  };
}

/**
 * @route   POST /api/documents/:documentNumber/payments/:paymentId/reconcile
 * @desc    Mark payment as reconciled in accounting system
 * @access  George (Finance), Admin
 * 
 * @body    {
 *            reconciliationReference?: string  // Accounting system reference
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     paymentId: string,
 *     isReconciled: true,
 *     reconciledAt: Date,
 *     reconciledBy: string
 *   }
 * }
 * 
 * @note Once reconciled, document cannot be voided without accounting correction
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const { documentNumber, paymentId } = params;

    // Authenticate
    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    // Check permission - accounting reconciliation
    if (!hasPermission(auth, 'FINANCE', 'RECONCILE')) {
      return errors.forbidden();
    }

    const body = await request.json() || {};
    const { reconciliationReference } = body;

    // Get document
    const document = await FinancialDocument.findOne({ documentNumber });
    if (!document) {
      return errors.notFound('Document');
    }

    // Find payment
    const payment = document.payments.id(paymentId);
    if (!payment) {
      return errors.notFound('Payment');
    }

    if (payment.isReconciled) {
      return errors.conflict('Payment already reconciled');
    }

    // Mark reconciled
    payment.isReconciled = true;
    payment.reconciledAt = new Date();
    payment.reconciledBy = new Types.ObjectId(auth.userId);
    
    if (reconciliationReference) {
      payment.notes = payment.notes ? 
        `${payment.notes} | Reconciled: ${reconciliationReference}` :
        `Reconciled: ${reconciliationReference}`;
    }

    await document.save();

    // Log to staff activity
    const { Staff } = await import('@/lib/models/Staff');
    const staff = await Staff.findOne({ user: new Types.ObjectId(auth.userId) });
    if (staff) {
      await staff.logActivity('PAYMENT_RECONCILED', 'DOCUMENT', {
        targetId: document._id,
        targetNumber: documentNumber,
        details: {
          paymentId,
          amount: payment.amount,
          reconciliationReference
        }
      });
    }

    return successResponse({
      paymentId,
      isReconciled: true,
      reconciledAt: payment.reconciledAt,
      reconciledBy: auth.userId,
      reconciliationReference
    }, 'Payment marked as reconciled');

  } catch (error) {
    console.error('Reconcile payment error:', error);
    return errors.serverError();
  }
}
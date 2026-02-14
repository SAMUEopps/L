// app/api/documents/[documentNumber]/payments/route.ts

/**
 * DOCUMENT PAYMENTS API
 * 
 * POST /api/documents/:documentNumber/payments - Record payment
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
 * @route   POST /api/documents/:documentNumber/payments
 * @desc    Record payment on invoice (supports partial payments)
 * @access  George (Finance), Admin
 * 
 * @body    {
 *            amount: number,
 *            method: 'CASH' | 'BANK_TRANSFER' | 'MPESA' | 'CHEQUE' | 'CARD' | 'CREDIT_NOTE',
 *            reference?: string,        // MPESA code, Cheque number
 *            receivedAt?: string (ISO), // Default: now
 *            notes?: string
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     documentNumber: string,
 *     status: 'PARTIAL' | 'PAID',
 *     total: number,
 *     amountPaid: number,
 *     balanceDue: number,
 *     paymentProgress: number,
 *     payments: Payment[],
 *     lastPayment: Payment
 *   },
 *   message: 'Payment recorded'
 * }
 * 
 * @sideEffects
 *   - Updates document status (ISSUED → PARTIAL → PAID)
 *   - Updates client account
 *   - If fully paid, may complete linked order
 *   - Logs to staff activity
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

    // Check permission
    if (!hasPermission(auth, 'INVOICE', 'UPDATE') && !hasPermission(auth, 'CASH_SALE', 'UPDATE')) {
      return errors.forbidden();
    }

    const body = await request.json();
    const { amount, method, reference, receivedAt, notes } = body;

    // Validation
    if (!amount || amount <= 0) {
      return errors.validationError('Valid payment amount required');
    }

    if (!method || !['CASH', 'BANK_TRANSFER', 'MPESA', 'CHEQUE', 'CARD', 'CREDIT_NOTE'].includes(method)) {
      return errors.validationError('Valid payment method required');
    }

    // Get document
    const document = await FinancialDocument.findOne({ documentNumber });
    if (!document) {
      return errors.notFound('Document');
    }

    // Only invoices and partial payments allowed
    if (document.documentType !== 'INVOICE') {
      return errors.badRequest('Payments only recorded on invoices');
    }

    if (!['ISSUED', 'PARTIAL', 'OVERDUE'].includes(document.status)) {
      return errors.badRequest(`Cannot record payment on ${document.status} invoice`);
    }

    if (document.voidInfo.isVoided) {
      return errors.badRequest('Cannot record payment on voided document');
    }

    // Check amount doesn't exceed balance
    if (amount > document.balanceDue) {
      return errors.badRequest(
        `Payment amount KSh ${amount.toLocaleString()} exceeds balance due of KSh ${document.balanceDue.toLocaleString()}`
      );
    }

    // Record payment
    await document.recordPayment(
      amount,
      method,
      new Types.ObjectId(auth.userId),
      reference,
      notes
    );

    await document.save();

    // Update client account
    const { Client } = await import('@/lib/models/Client');
    await Client.findByIdAndUpdate(document.client.clientId, {
      $inc: { 'account.totalPaid': amount }
    });

    // If fully paid, check linked order
    if (document.status === 'PAID' && document.order) {
      // TODO: Check if order should be marked complete
      // await checkOrderCompletion(document.order);
    }

    // Log to staff activity
    const { Staff } = await import('@/lib/models/Staff');
    const staff = await Staff.findOne({ user: new Types.ObjectId(auth.userId) });
    if (staff) {
      await staff.logActivity('INVOICE_PAID', 'DOCUMENT', {
        targetId: document._id,
        targetNumber: documentNumber,
        details: {
          amount,
          method,
          newBalance: document.balanceDue,
          isFullyPaid: document.status === 'PAID'
        }
      });
    }

    // Send thank you if fully paid
    if (document.status === 'PAID') {
      sendPaymentConfirmation(document).catch(err =>
        console.error('Failed to send confirmation:', err)
      );
    }

    return successResponse({
      documentNumber: document.documentNumber,
      status: document.status,
      total: document.total,
      amountPaid: document.amountPaid,
      balanceDue: document.balanceDue,
      paymentProgress: Math.round((document.amountPaid / document.total) * 100),
      payments: document.payments.map((p: any) => ({
        _id: p._id,
        amount: p.amount,
        method: p.method,
        reference: p.reference,
        receivedAt: p.receivedAt,
        receivedBy: p.receivedBy,
        isReconciled: p.isReconciled,
        notes: p.notes
      })),
      lastPayment: {
        amount,
        method,
        reference,
        receivedAt: new Date()
      }
    }, document.status === 'PAID' ? 
      'Payment recorded. Invoice fully paid!' : 
      `Payment recorded. Balance remaining: KSh ${document.balanceDue.toLocaleString()}`);

  } catch (error: any) {
    console.error('Record payment error:', error);
    
    if (error.message.includes('exceeds balance')) {
      return errors.badRequest(error.message);
    }
    
    return errors.serverError();
  }
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

async function sendPaymentConfirmation(document: any): Promise<void> {
  // TODO: Send thank you email/SMS
  console.log(`Payment confirmation sent for ${document.documentNumber}`);
}
// app/api/clients/[id]/payments/route.ts

/**
 * CLIENT PAYMENTS API
 * 
 * POST /api/clients/[id]/payments
 * Record payment from client
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Client } from '@/lib/models/Client';
import { Types } from 'mongoose';

const successResponse = (data: any, status = 200) => 
  NextResponse.json({ success: true, data }, { status });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

interface RouteParams {
  params: { id: string };
}

/**
 * @route   POST /api/clients/[id]/payments
 * @desc    Record payment from client
 * @access  Staff, Admin, Manager
 * 
 * Request Body:
 * {
 *   "amount": 50000,
 *   "method": "MPESA" | "BANK_TRANSFER" | "CASH" | "CHEQUE" | "CARD" | "CREDIT_NOTE",
 *   "reference": "QK7X9P2M",
 *   "againstInvoice": "invoice-id",
 *   "invoiceNumber": "INV-2024-001234",
 *   "notes": "Partial payment, balance next week"
 * }
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { id } = params;
    const body = await request.json();

    if (!Types.ObjectId.isValid(id)) {
      return errorResponse('Invalid client ID', 400);
    }

    // Validation
    if (!body.amount || body.amount <= 0) {
      return errorResponse('Valid payment amount required', 400);
    }

    if (!body.method || !['MPESA', 'BANK_TRANSFER', 'CASH', 'CHEQUE', 'CARD', 'CREDIT_NOTE'].includes(body.method)) {
      return errorResponse('Valid payment method required', 400);
    }

    const client = await Client.findById(id);
    if (!client) {
      return errorResponse('Client not found', 404);
    }

    // Record payment using model method
    await client.recordPayment(
      body.amount,
      body.method,
      body.againstInvoice ? new Types.ObjectId(body.againstInvoice) : undefined,
      body.invoiceNumber,
      new Types.ObjectId(session.user.id),
      body.notes
    );

    // Check if credit suspension should be lifted
    let creditRestored = false;
    if (client.flags.creditSuspended && client.account.balanceDue <= 0) {
      client.flags.creditSuspended = false;
      await client.save();
      creditRestored = true;
      
      // Log restoration
      await client.logCommunication(
        'EMAIL',
        'OUTBOUND',
        'Credit suspension lifted - balance cleared',
        new Types.ObjectId(session.user.id),
        { outcome: 'Credit restored' }
      );
    }

    // Check flags after payment
    await client.evaluateFlags();

    return successResponse({
      message: 'Payment recorded successfully',
      payment: {
        amount: body.amount,
        method: body.method,
        reference: body.reference,
        date: new Date(),
        recordedBy: session.user.id
      },
      account: {
        totalPaid: client.account.totalPaid,
        balanceDue: client.account.balanceDue,
        availableCredit: client.account.availableCredit,
        lastPaymentDate: client.account.lastPaymentDate
      },
      flags: {
        creditRestored,
        creditSuspended: client.flags.creditSuspended,
        isSlowPayer: client.flags.isSlowPayer
      },
      canPlaceOrder: client.canPlaceOrder(10000)
    }, 201);

  } catch (error: any) {
    console.error('Error recording payment:', error);
    return errorResponse(error.message || 'Failed to record payment', 500);
  }
}

/**
 * @route   GET /api/clients/[id]/payments
 * @desc    Get payment history
 * @access  Staff, Admin, Manager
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
    
    const limit = parseInt(searchParams.get('limit') || '20');
    const since = searchParams.get('since');

    if (!Types.ObjectId.isValid(id)) {
      return errorResponse('Invalid client ID', 400);
    }

    const client = await Client.findById(id)
      .select('payments account')
      .populate('payments.recordedBy', 'firstName lastName');

    if (!client) {
      return errorResponse('Client not found', 404);
    }

    let payments = client.payments || [];

    if (since) {
      const sinceDate = new Date(since);
      payments = payments.filter((p: any) => p.date >= sinceDate);
    }

    payments = payments
      .sort((a: any, b: any) => b.date - a.date)
      .slice(0, limit);

    return successResponse({
      payments: payments.map((p: any) => ({
        _id: p._id,
        amount: p.amount,
        currency: p.currency,
        date: p.date,
        method: p.method,
        reference: p.reference,
        invoiceNumber: p.invoiceNumber,
        recordedBy: p.recordedBy,
        notes: p.notes
      })),
      summary: {
        totalPayments: client.payments?.length || 0,
        totalPaid: client.account.totalPaid,
        lastPaymentDate: client.account.lastPaymentDate,
        lastPaymentAmount: client.account.lastPaymentAmount
      }
    });

  } catch (error: any) {
    console.error('Error fetching payments:', error);
    return errorResponse(error.message || 'Failed to fetch payments', 500);
  }
}
// app/api/documents/[documentNumber]/_delivery-confirmed/route.ts

/**
 * DOCUMENTS: Delivery Confirmation Handler
 * 
 * POST /api/documents/:documentNumber/_delivery-confirmed
 * Called by Packaging/Delivery module when order is delivered
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { FinancialDocument } from '@/lib/models/FinancialDocument';
import { successResponse, errorResponse } from '@/lib/utils/api-response';

/**
 * @route   POST /api/documents/:documentNumber/_delivery-confirmed
 * @desc    Mark document as delivered, trigger payment reminders if needed
 * @access  Internal API
 * 
 * @body    {
 *            deliveredAt: string (ISO date),
 *            deliveredBy: string,
 *            recipientName: string,
 *            proofOfDelivery?: string
 *          }
 */
export async function POST(
  request: NextRequest,
  { params }: { params: { documentNumber: string } }
) {
  try {
    await dbConnect();

    const body = await request.json();

    const document = await FinancialDocument.findOne({ 
      documentNumber: params.documentNumber 
    });

    if (!document) {
      return errorResponse('Document not found', 404);
    }

    // Update delivery info
    document.deliveryInfo = {
      deliveredAt: new Date(body.deliveredAt),
      deliveredBy: body.deliveredBy,
      recipientName: body.recipientName,
      proofOfDelivery: body.proofOfDelivery
    };

    // If invoice was ISSUED, keep it as ISSUED (awaiting payment)
    // If it was PAID, no change needed
    
    await document.save();

    // Schedule payment reminder if balance due
    if (document.balanceDue > 0 && document.status === 'ISSUED') {
      // Integration with Messaging module for payment reminders
      console.log(`[Messaging] Schedule payment reminder for ${params.documentNumber}`);
    }

    return successResponse({
      message: 'Delivery confirmed',
      documentNumber: params.documentNumber,
      status: document.status,
      balanceDue: document.balanceDue
    });

  } catch (error: any) {
    console.error('Error confirming delivery:', error);
    return errorResponse(error.message || 'Confirmation failed', 500);
  }
}
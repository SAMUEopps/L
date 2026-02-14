// app/api/orders/_internal/document-update/route.ts

/**
 * INTERNAL: Document Update from Documents Module
 * 
 * POST /api/orders/_internal/document-update
 * Called by Documents module when invoices are created/updated
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { Order } from '@/lib/models/Order';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   POST /api/orders/_internal/document-update
 * @desc    Update order with document reference (internal use)
 * @access  Internal API (service-to-service)
 * 
 * @headers X-Internal-API-Key (for authentication)
 * 
 * @body    {
 *            orderId: string,
 *            documentType: 'invoice' | 'delivery_note' | 'receipt',
 *            documentId: string,
 *            documentNumber: string,
 *            action: 'created' | 'updated' | 'voided'
 *          }
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    // Internal API authentication
    const apiKey = request.headers.get('X-Internal-API-Key');
    if (apiKey !== process.env.INTERNAL_API_KEY) {
      return errorResponse('Unauthorized', 401);
    }

    const body = await request.json();

    const order = await Order.findById(body.orderId);
    if (!order) {
      return errorResponse('Order not found', 404);
    }

    // Add or update document reference
    const existingDocIndex = order.generatedDocuments.findIndex(
      (d: any) => d.documentId.toString() === body.documentId
    );

    if (existingDocIndex >= 0) {
      // Update existing
      order.generatedDocuments[existingDocIndex].number = body.documentNumber;
    } else {
      // Add new
      order.generatedDocuments.push({
        type: body.documentType,
        documentId: new Types.ObjectId(body.documentId),
        number: body.documentNumber,
        createdAt: new Date()
      });
    }

    // Add system message
    const actionText = body.action === 'voided' ? 'voided' : body.action === 'created' ? 'created' : 'updated';
    order.addSystemMessage(`${body.documentType.replace('_', ' ').toUpperCase()} ${body.documentNumber} ${actionText}`);

    await order.save();

    return successResponse({
      message: 'Order document reference updated',
      orderNumber: order.orderNumber,
      documents: order.generatedDocuments
    });

  } catch (error: any) {
    console.error('Error in internal document update:', error);
    return errorResponse(error.message || 'Update failed', 500);
  }
}
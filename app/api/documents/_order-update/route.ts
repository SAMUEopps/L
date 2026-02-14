// app/api/documents/_order-update/route.ts

/**
 * DOCUMENTS: Order Update Handler
 * 
 * POST /api/documents/_order-update
 * Called by Orders module when order status changes
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { FinancialDocument } from '@/lib/models/FinancialDocument';
import { Client } from '@/lib/models/Client';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   POST /api/documents/_order-update
 * @desc    Handle order status changes from Orders module
 * @access  Internal API
 * 
 * @body    {
 *            orderId: string,
 *            orderNumber: string,
 *            status: string,
 *            clientId: string,
 *            total: number,
 *            action: 'create_draft_invoice' | 'finalize_invoice' | 'mark_paid'
 *          }
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const body = await request.json();

    switch (body.action) {
      case 'create_draft_invoice': {
        // Check if draft already exists
        const existing = await FinancialDocument.findOne({
          'metadata.orderId': new Types.ObjectId(body.orderId),
          status: 'DRAFT'
        });

        if (existing) {
          return successResponse({ message: 'Draft invoice already exists', documentId: existing._id });
        }

        // Get client details
        const client = await Client.findById(body.clientId);
        if (!client) {
          return errorResponse('Client not found', 404);
        }

        // Create draft invoice
        const invoiceNumber = await generateInvoiceNumber();
        const invoice = new FinancialDocument({
          documentType: 'INVOICE',
          documentNumber: invoiceNumber,
          client: {
            clientId: client._id,
            name: client.name,
            email: client.email,
            phone: client.phone,
            address: client.billingAddress
          },
          issueDate: new Date(),
          dueDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), // 30 days
          items: [], // Will be populated from order items
          subtotal: body.total * 0.84, // Approximate without tax
          taxRate: 16,
          tax: body.total * 0.16,
          total: body.total,
          balanceDue: body.total,
          status: 'DRAFT',
          metadata: {
            orderId: new Types.ObjectId(body.orderId),
            orderNumber: body.orderNumber,
            source: 'order_system'
          }
        });

        await invoice.save();

        return successResponse({
          message: 'Draft invoice created',
          documentId: invoice._id,
          documentNumber: invoiceNumber
        });
      }

      case 'finalize_invoice': {
        // Find and finalize draft invoice
        const invoice = await FinancialDocument.findOneAndUpdate(
          {
            'metadata.orderId': new Types.ObjectId(body.orderId),
            status: 'DRAFT'
          },
          {
            status: 'ISSUED',
            issueDate: new Date()
          },
          { new: true }
        );

        if (!invoice) {
          return errorResponse('Draft invoice not found', 404);
        }

        return successResponse({
          message: 'Invoice finalized and issued',
          documentId: invoice._id,
          documentNumber: invoice.documentNumber
        });
      }

      case 'mark_paid': {
        // Mark associated invoices as paid
        const result = await FinancialDocument.updateMany(
          {
            'metadata.orderId': new Types.ObjectId(body.orderId),
            status: { $in: ['ISSUED', 'PARTIAL'] }
          },
          {
            status: 'PAID',
            amountPaid: body.total,
            balanceDue: 0,
            lastPaymentDate: new Date()
          }
        );

        return successResponse({
          message: 'Invoices marked as paid',
          updatedCount: result.modifiedCount
        });
      }

      default:
        return errorResponse('Unknown action', 400);
    }

  } catch (error: any) {
    console.error('Error in order update handler:', error);
    return errorResponse(error.message || 'Processing failed', 500);
  }
}

// Helper to generate invoice number
async function generateInvoiceNumber(): Promise<string> {
  const year = new Date().getFullYear();
  const prefix = `INV-${year}-`;
  
  const lastDoc = await FinancialDocument.findOne(
    { documentNumber: { $regex: `^${prefix}` } },
    { documentNumber: 1 },
    { sort: { documentNumber: -1 } }
  );
  
  let sequence = 1;
  if (lastDoc) {
    const parts = lastDoc.documentNumber.split('-');
    sequence = parseInt(parts[2]) + 1;
  }
  
  return `${prefix}${sequence.toString().padStart(6, '0')}`;
}
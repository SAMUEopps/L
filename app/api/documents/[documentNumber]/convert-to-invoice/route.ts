// app/api/documents/[documentNumber]/convert-to-invoice/route.ts

/**
 * QUOTATION CONVERSION API
 * 
 * POST /api/documents/:documentNumber/convert-to-invoice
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
 * @route   POST /api/documents/:documentNumber/convert-to-invoice
 * @desc    Convert accepted quotation to invoice
 * @access  Jacky, Admin
 * 
 * @body    {
 *            dueDate: string (ISO, required),
 *            adjustments?: {
 *              items?: [...],  // Optional item changes
 *              discount?: number
 *            }
 *          }
 * 
 * @response 201 {
 *   success: true,
 *   data: {
 *     originalQuotation: { number, status: 'CONVERTED' },
 *     newInvoice: { number, status: 'DRAFT', ... },
 *     message: 'Quotation converted to invoice'
 *   }
 * }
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

    if (!hasPermission(auth, 'QUOTATION', 'CONVERT') && !hasPermission(auth, 'INVOICE', 'CREATE')) {
      return errors.forbidden();
    }

    const body = await request.json();
    const { dueDate, adjustments } = body;

    if (!dueDate) {
      return errors.validationError('Due date required for invoice');
    }

    // Get quotation
    const quotation = await FinancialDocument.findOne({ 
      documentNumber,
      documentType: 'QUOTATION'
    });

    if (!quotation) {
      return errors.notFound('Quotation');
    }

    // Check status
    if (!['ISSUED', 'ACCEPTED'].includes(quotation.status)) {
      return errors.badRequest(`Cannot convert ${quotation.status} quotation`);
    }

    // Generate invoice number
    const invoiceNumber = await FinancialDocument.generateNumber('INVOICE');

    // Build items (with optional adjustments)
    let items = quotation.items;
    if (adjustments?.items) {
      items = adjustments.items.map((item: any, index: number) => ({
        lineNumber: index + 1,
        sku: item.sku,
        name: item.name,
        description: item.description,
        quantity: item.quantity,
        unit: item.unit || 'pcs',
        unitPrice: item.unitPrice,
        discountPercent: item.discountPercent || 0,
        discountAmount: 0,
        total: 0
      }));
    }

    // Create invoice
    const invoice = new FinancialDocument({
      documentType: 'INVOICE',
      documentNumber: invoiceNumber,
      order: quotation.order,
      issuer: quotation.issuer, // Copy snapshot
      client: quotation.client, // Copy snapshot
      items,
      currency: quotation.currency,
      taxRate: adjustments?.taxRate || quotation.taxRate,
      shippingAmount: adjustments?.shippingAmount || quotation.shippingAmount,
      status: 'DRAFT',
      statusHistory: [{
        status: 'DRAFT',
        changedBy: new Types.ObjectId(auth.userId),
        notes: `Created from quotation ${documentNumber}`
      }],
      dueDate: new Date(dueDate),
      delivery: quotation.delivery,
      clientNotes: quotation.clientNotes,
      internalNotes: `Converted from ${documentNumber}. ${quotation.internalNotes || ''}`,
      createdBy: new Types.ObjectId(auth.userId)
    });

    invoice.recalculateTotals();

    // Apply discount if specified
    if (adjustments?.discount) {
      // Apply to first item or distribute
      const discountPerItem = adjustments.discount / items.length;
      for (const item of invoice.items) {
        item.discountAmount = discountPerItem;
      }
      invoice.recalculateTotals();
    }

    await invoice.save();

    // Mark quotation as converted
    quotation.status = 'CONVERTED';
    quotation.statusHistory.push({
      status: 'CONVERTED',
      changedBy: new Types.ObjectId(auth.userId),
      notes: `Converted to invoice ${invoiceNumber}`
    });
    await quotation.save();

    // Log
    const { Staff } = await import('@/lib/models/Staff');
    const staff = await Staff.findOne({ user: new Types.ObjectId(auth.userId) });
    if (staff) {
      await staff.logActivity('QUOTATION_CONVERTED', 'DOCUMENT', {
        targetId: quotation._id,
        targetNumber: documentNumber,
        details: {
          invoiceNumber,
          invoiceId: invoice._id
        }
      });
    }

    return successResponse({
      originalQuotation: {
        documentNumber: quotation.documentNumber,
        status: 'CONVERTED'
      },
      newInvoice: {
        _id: invoice._id,
        documentNumber: invoice.documentNumber,
        status: 'DRAFT',
        total: invoice.total,
        dueDate: invoice.dueDate,
        canIssue: true
      }
    }, 'Quotation converted to invoice. Review and issue when ready.');

  } catch (error) {
    console.error('Convert quotation error:', error);
    return errors.serverError();
  }
}
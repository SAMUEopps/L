// app/api/documents/[documentNumber]/accept/route.ts

/**
 * QUOTATION ACCEPTANCE API
 * 
 * POST /api/documents/:documentNumber/accept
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
 * @route   POST /api/documents/:documentNumber/accept
 * @desc    Mark quotation as accepted by client
 * @access  Any staff (recording client decision), or system (client portal)
 * 
 * @body    {
 *            acceptedBy?: string (client name if different),
 *            notes?: string
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     documentNumber: string,
 *     status: 'ACCEPTED',
 *     canConvertToInvoice: boolean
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

    const document = await FinancialDocument.findOne({
      documentNumber,
      documentType: 'QUOTATION'
    });

    if (!document) {
      return errors.notFound('Quotation');
    }

    if (document.status !== 'ISSUED') {
      return errors.badRequest(`Cannot accept ${document.status} quotation`);
    }

    if (document.expiryDate && new Date() > document.expiryDate) {
      return errors.badRequest('Quotation has expired');
    }

    const body = await request.json() || {};

    document.status = 'ACCEPTED';
    document.statusHistory.push({
      status: 'ACCEPTED',
      changedBy: new Types.ObjectId(auth.userId),
      notes: body.notes || `Accepted by client${body.acceptedBy ? `: ${body.acceptedBy}` : ''}`
    });

    await document.save();

    // Log
    const { Staff } = await import('@/lib/models/Staff');
    const staff = await Staff.findOne({ user: new Types.ObjectId(auth.userId) });
    if (staff) {
      await staff.logActivity('QUOTATION_ACCEPTED', 'DOCUMENT', {
        targetId: document._id,
        targetNumber: documentNumber
      });
    }

    return successResponse({
      documentNumber: document.documentNumber,
      status: 'ACCEPTED',
      canConvertToInvoice: true,
      message: 'Quotation accepted. Ready to convert to invoice.'
    });

  } catch (error) {
    console.error('Accept quotation error:', error);
    return errors.serverError();
  }
}
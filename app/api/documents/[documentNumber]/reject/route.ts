// app/api/documents/[documentNumber]/reject/route.ts

/**
 * QUOTATION REJECTION API
 * 
 * POST /api/documents/:documentNumber/reject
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
 * @route   POST /api/documents/:documentNumber/reject
 * @desc    Mark quotation as rejected by client
 * @access  Any staff
 * 
 * @body    {
 *            reason: string (required),
 *            followUp?: string
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     documentNumber: string,
 *     status: 'REJECTED'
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

    const body = await request.json();
    const { reason, followUp } = body;

    if (!reason) {
      return errors.validationError('Rejection reason required');
    }

    const document = await FinancialDocument.findOne({
      documentNumber,
      documentType: 'QUOTATION'
    });

    if (!document) {
      return errors.notFound('Quotation');
    }

    if (!['ISSUED', 'ACCEPTED'].includes(document.status)) {
      return errors.badRequest(`Cannot reject ${document.status} quotation`);
    }

    document.status = 'REJECTED';
    document.statusHistory.push({
      status: 'REJECTED',
      changedBy: new Types.ObjectId(auth.userId),
      notes: `Rejected: ${reason}${followUp ? `. Follow-up: ${followUp}` : ''}`
    });

    await document.save();

    // Log
    const { Staff } = await import('@/lib/models/Staff');
    const staff = await Staff.findOne({ user: new Types.ObjectId(auth.userId) });
    if (staff) {
      await staff.logActivity('QUOTATION_REJECTED', 'DOCUMENT', {
        targetId: document._id,
        targetNumber: documentNumber,
        details: { reason }
      });
    }

    return successResponse({
      documentNumber: document.documentNumber,
      status: 'REJECTED'
    }, 'Quotation marked as rejected');

  } catch (error) {
    console.error('Reject quotation error:', error);
    return errors.serverError();
  }
}
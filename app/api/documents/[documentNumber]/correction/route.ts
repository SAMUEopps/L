// app/api/documents/[documentNumber]/correction/route.ts

/**
 * DOCUMENT CORRECTION API
 * 
 * POST /api/documents/:documentNumber/correction - Create replacement document
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { FinancialDocument } from '@/lib/models/FinancialDocument';
import { authenticateRequest, hasPermission } from '@/lib/middleware/auth';
import { successResponse, createdResponse, errors } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

interface RouteParams {
  params: { documentNumber: string };
}

/**
 * @route   POST /api/documents/:documentNumber/correction
 * @desc    Create corrected replacement for voided/voiding document
 * @access  Jacky, Gilbert, Admin
 * 
 * @body    {
 *            corrections: {
 *              items?: [...],        // Corrected items
 *              clientNotes?: string,
 *              dueDate?: string      // If invoice
 *            },
 *            voidOriginal?: boolean  // Auto-void original after creating correction
 *          }
 * 
 * @response 201 {
 *   success: true,
 *   data: {
 *     originalDocument: string,
 *     correction: Document,
 *     message: string
 *   }
 * }
 * 
 * @workflow
 *   1. Copies data from original document
 *   2. Applies corrections
 *   3. Creates new document in DRAFT
 *   4. Links to original (void chain)
 *   5. Optionally voids original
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

    const originalDoc = await FinancialDocument.findOne({ documentNumber });
    if (!originalDoc) {
      return errors.notFound('Original document');
    }

    // Check create permission for document type
    const resourceMap: any = {
      'INVOICE': 'INVOICE',
      'QUOTATION': 'QUOTATION',
      'CASH_SALE': 'CASH_SALE'
    };
    
    if (!hasPermission(auth, resourceMap[originalDoc.documentType], 'CREATE')) {
      return errors.forbidden();
    }

    const body = await request.json();
    const { corrections, voidOriginal = false } = body;

    // Generate new document number
    const newDocumentNumber = await FinancialDocument.generateNumber(originalDoc.documentType);

    // Create correction document
    const correctionData: any = {
      documentType: originalDoc.documentType,
      documentNumber: newDocumentNumber,
      order: originalDoc.order,
      issuer: originalDoc.issuer, // Copy issuer snapshot
      client: originalDoc.client,   // Copy client snapshot
      currency: originalDoc.currency,
      taxRate: originalDoc.taxRate,
      delivery: originalDoc.delivery,
      createdBy: new Types.ObjectId(auth.userId),
      voidInfo: {
        isVoided: false,
        originalDocument: originalDoc._id  // Link back to original
      },
      statusHistory: [{
        status: 'DRAFT',
        changedBy: new Types.ObjectId(auth.userId),
        notes: `Correction of ${originalDoc.documentNumber}`
      }]
    };

    // Apply corrections
    if (corrections?.items) {
      correctionData.items = corrections.items.map((item: any, index: number) => ({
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
    } else {
      // Copy items from original
      correctionData.items = originalDoc.items;
    }

    if (corrections?.clientNotes !== undefined) {
      correctionData.clientNotes = corrections.clientNotes;
    } else {
      correctionData.clientNotes = originalDoc.clientNotes;
    }

    if (corrections?.dueDate && originalDoc.documentType === 'INVOICE') {
      correctionData.dueDate = new Date(corrections.dueDate);
    } else {
      correctionData.dueDate = originalDoc.dueDate;
    }

    if (corrections?.expiryDate && originalDoc.documentType === 'QUOTATION') {
      correctionData.expiryDate = new Date(corrections.expiryDate);
    } else {
      correctionData.expiryDate = originalDoc.expiryDate;
    }

    const correction = new FinancialDocument(correctionData);
    correction.recalculateTotals();
    await correction.save();

    // Void original if requested
    if (voidOriginal && !originalDoc.voidInfo.isVoided) {
      await originalDoc.void(
        new Types.ObjectId(auth.userId),
        `Corrected by ${newDocumentNumber}`,
        correction._id
      );
      await originalDoc.save();
    }

    // Log activity
    const { Staff } = await import('@/lib/models/Staff');
    const staff = await Staff.findOne({ user: new Types.ObjectId(auth.userId) });
    if (staff) {
      await staff.logActivity('DOCUMENT_CORRECTION_CREATED', originalDoc.documentType, {
        targetId: correction._id,
        targetNumber: correction.documentNumber,
        metadata: {
          originalDocument: originalDoc.documentNumber,
          voidedOriginal: voidOriginal
        }
      });
    }

    return createdResponse({
      originalDocument: originalDoc.documentNumber,
      correction: {
        _id: correction._id,
        documentNumber: correction.documentNumber,
        status: correction.status,
        total: correction.total,
        isEditable: true,
        linkedToOriginal: true
      },
      voidedOriginal: voidOriginal
    }, `Correction document ${correction.documentNumber} created${voidOriginal ? ' and original voided' : ''}`);

  } catch (error) {
    console.error('Create correction error:', error);
    return errors.serverError();
  }
}
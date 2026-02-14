// app/api/documents/[documentNumber]/route.ts

/**
 * DOCUMENT INDIVIDUAL API
 * 
 * GET /api/documents/:documentNumber    - Get document details
 * PATCH /api/documents/:documentNumber  - Update DRAFT document
 * DELETE /api/documents/:documentNumber - Delete DRAFT document
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { FinancialDocument } from '@/lib/models/FinancialDocument';
import { authenticateRequest, hasPermission } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';

interface RouteParams {
  params: { documentNumber: string };
}

// ============================================================================
// GET /api/documents/:documentNumber - Get document details
// ============================================================================

/**
 * @route   GET /api/documents/:documentNumber
 * @desc    Get complete document details including payment history
 * @access  Staff with READ permission on document type, or creator, or admin
 * 
 * @query   {
 *            includeHistory?: boolean (default: true),
 *            includeRelated?: boolean (default: false) // Include order, replacement docs
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     document: Document,
 *     isEditable: boolean,
 *     canIssue: boolean,
 *     canVoid: boolean,
 *     canReceivePayment: boolean,
 *     relatedDocuments?: Document[] // Void chain, order docs
 *   }
 * }
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const { documentNumber } = params;

    // Authenticate
    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    // Parse options
    const { searchParams } = new URL(request.url);
    const includeHistory = searchParams.get('includeHistory') !== 'false';
    const includeRelated = searchParams.get('includeRelated') === 'true';

    // Find document
    const document = await FinancialDocument.findOne({ documentNumber })
      .populate('order', 'orderNumber status items')
      .populate('createdBy', 'firstName lastName')
      .populate('issuedBy', 'firstName lastName')
      .populate('voidInfo.voidedBy', 'firstName lastName')
      .populate('voidInfo.replacementDocument', 'documentNumber status')
      .populate('voidInfo.originalDocument', 'documentNumber status');

    if (!document) {
      return errors.notFound('Document');
    }

    // Check permissions
    const typePerm = document.documentType === 'CASH_SALE' ? 'CASH_SALE' : 
                     document.documentType === 'QUOTATION' ? 'QUOTATION' : 'INVOICE';
    
    const canRead = hasPermission(auth, typePerm, 'READ') || 
                    document.createdBy.toString() === auth.userId ||
                    hasPermission(auth, 'DOCUMENT', 'ADMIN');

    if (!canRead) {
      return errors.forbidden();
    }

    // Calculate permissions
    const isEditable = !document.isLocked && document.status === 'DRAFT' && !document.voidInfo.isVoided;
    const canIssue = isEditable && 
                     (document.documentType !== 'INVOICE' || document.dueDate) &&
                     (document.documentType !== 'QUOTATION' || document.expiryDate);
    const canVoid = document.isLocked && 
                    !document.voidInfo.isVoided && 
                    !['CANCELLED', 'WRITTEN_OFF'].includes(document.status);
    const canReceivePayment = document.documentType === 'INVOICE' && 
                               ['ISSUED', 'PARTIAL', 'OVERDUE'].includes(document.status) &&
                               document.balanceDue > 0;

    const response: any = {
      document: {
        _id: document._id,
        documentNumber: document.documentNumber,
        documentType: document.documentType,
        status: document.status,
        statusHistory: includeHistory ? document.statusHistory : undefined,
        isLocked: document.isLocked,
        lockedAt: document.lockedAt,
        issuer: document.issuer,
        client: document.client,
        items: document.items,
        subtotal: document.subtotal,
        taxRate: document.taxRate,
        taxAmount: document.taxAmount,
        shippingAmount: document.shippingAmount,
        total: document.total,
        amountPaid: document.amountPaid,
        balanceDue: document.balanceDue,
        payments: document.payments,
        dueDate: document.dueDate,
        expiryDate: document.expiryDate,
        issueDate: document.issueDate,
        delivery: document.delivery,
        clientNotes: document.clientNotes,
        internalNotes: document.internalNotes,
        voidInfo: document.voidInfo,
        createdBy: document.createdBy,
        issuedBy: document.issuedBy,
        createdAt: document.createdAt,
        updatedAt: document.updatedAt,
        printedAt: document.printedAt,
        emailedAt: document.emailedAt,
        emailCount: document.emailCount
      },
      permissions: {
        isEditable,
        canIssue,
        canVoid,
        canReceivePayment,
        canPrint: document.isLocked,
        canEmail: document.isLocked
      },
      calculated: {
        daysOverdue: document.documentType === 'INVOICE' ? 
          Math.max(0, Math.ceil((Date.now() - (document.dueDate?.getTime() || 0)) / (1000 * 60 * 60 * 24))) : 
          null,
        daysUntilExpiry: document.documentType === 'QUOTATION' && document.expiryDate ?
          Math.ceil((document.expiryDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24)) :
          null,
        paymentProgress: document.total > 0 ? Math.round((document.amountPaid / document.total) * 100) : 0
      }
    };

    // Include related documents (void chain)
    if (includeRelated) {
      const related: any = {};
      
      if (document.order) {
        related.order = document.order;
      }
      
      if (document.voidInfo.replacementDocument) {
        related.replacementDocument = document.voidInfo.replacementDocument;
      }
      
      if (document.voidInfo.originalDocument) {
        related.originalDocument = document.voidInfo.originalDocument;
      }
      
      if (Object.keys(related).length > 0) {
        response.related = related;
      }
    }

    return successResponse(response);

  } catch (error) {
    console.error('Get document error:', error);
    return errors.serverError();
  }
}

// ============================================================================
// PATCH /api/documents/:documentNumber - Update DRAFT document
// ============================================================================

/**
 * @route   PATCH /api/documents/:documentNumber
 * @desc    Update DRAFT document (items, dates, notes)
 * @access  Creator or Admin (only while DRAFT)
 * 
 * @body    {
 *            items?: [...],           // Full replacement of items
 *            dueDate?: string,        // INVOICE only
 *            expiryDate?: string,     // QUOTATION only
 *            destination?: {...},      // Delivery info
 *            clientNotes?: string,
 *            internalNotes?: string,
 *            taxRate?: number
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: UpdatedDocument,
 *   message: 'Document updated'
 * }
 * 
 * @error 409 { error: 'Document locked - cannot modify issued documents' }
 * @error 403 { error: 'Only creator or admin can edit draft' }
 */
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const { documentNumber } = params;

    // Authenticate
    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    const document = await FinancialDocument.findOne({ documentNumber });
    if (!document) {
      return errors.notFound('Document');
    }

    // Check if editable
    if (document.isLocked) {
      return errorResponse('Document locked - cannot modify issued documents', 409);
    }

    if (document.voidInfo.isVoided) {
      return errorResponse('Cannot edit voided document', 409);
    }

    // Check authorization (creator or admin)
    const isCreator = document.createdBy.toString() === auth.userId;
    const isAdmin = hasPermission(auth, 'DOCUMENT', 'ADMIN');
    
    if (!isCreator && !isAdmin) {
      return errors.forbidden('Only creator or admin can edit draft');
    }

    const body = await request.json();
    const allowedUpdates: any = {};

    // Update items (full replacement)
    if (body.items && Array.isArray(body.items)) {
      allowedUpdates.items = body.items.map((item: any, index: number) => ({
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

    // Update dates
    if (body.dueDate && document.documentType === 'INVOICE') {
      allowedUpdates.dueDate = new Date(body.dueDate);
    }

    if (body.expiryDate && document.documentType === 'QUOTATION') {
      allowedUpdates.expiryDate = new Date(body.expiryDate);
    }

    // Update delivery
    if (body.destination) {
      allowedUpdates.delivery = {
        address: body.destination.address,
        contactName: body.destination.contactName,
        contactPhone: body.destination.contactPhone,
        instructions: body.destination.instructions
      };
    }

    // Update notes
    if (body.clientNotes !== undefined) allowedUpdates.clientNotes = body.clientNotes;
    if (body.internalNotes !== undefined) allowedUpdates.internalNotes = body.internalNotes;

    // Update tax rate
    if (body.taxRate !== undefined) {
      allowedUpdates.taxRate = body.taxRate;
    }

    // Apply updates
    Object.assign(document, allowedUpdates);
    
    // Recalculate totals if items or tax changed
    if (body.items || body.taxRate !== undefined || body.shippingAmount !== undefined) {
      document.recalculateTotals();
    }

    await document.save();

    // Log update
    const { Staff } = await import('@/lib/models/Staff');
    const staff = await Staff.findOne({ user: new Types.ObjectId(auth.userId) });
    if (staff) {
      await staff.logActivity('DOCUMENT_UPDATED', 'DOCUMENT', {
        targetId: document._id,
        targetNumber: documentNumber,
        details: {
          updatedFields: Object.keys(allowedUpdates)
        }
      });
    }

    return successResponse({
      _id: document._id,
      documentNumber: document.documentNumber,
      status: document.status,
      items: document.items,
      subtotal: document.subtotal,
      taxAmount: document.taxAmount,
      total: document.total,
      balanceDue: document.balanceDue,
      updatedAt: document.updatedAt
    }, 'Document updated successfully');

  } catch (error: any) {
    console.error('Update document error:', error);
    
    if (error.message.includes('Cannot modify locked document')) {
      return errorResponse(error.message, 409);
    }
    
    return errors.serverError();
  }
}

// ============================================================================
// DELETE /api/documents/:documentNumber - Delete DRAFT document
// ============================================================================

/**
 * @route   DELETE /api/documents/:documentNumber
 * @desc    Hard delete DRAFT document (only DRAFT, only creator/admin)
 * @access  Creator or Admin
 * 
 * @response 200 {
 *   success: true,
 *   message: 'Document deleted'
 * }
 * 
 * @error 409 { error: 'Cannot delete issued document - use void instead' }
 */
export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const { documentNumber } = params;

    // Authenticate
    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    const document = await FinancialDocument.findOne({ documentNumber });
    if (!document) {
      return errors.notFound('Document');
    }

    // Can only delete DRAFT documents
    if (document.status !== 'DRAFT') {
      return errorResponse(
        `Cannot delete ${document.status} document. Use void workflow for issued documents.`,
        409
      );
    }

    // Check authorization
    const isCreator = document.createdBy.toString() === auth.userId;
    const isAdmin = hasPermission(auth, 'DOCUMENT', 'ADMIN');
    
    if (!isCreator && !isAdmin) {
      return errors.forbidden('Only creator or admin can delete');
    }

    // Remove from order if linked
    if (document.order) {
      const { Order } = await import('@/lib/models/Order');
      await Order.findByIdAndUpdate(document.order, {
        $pull: { generatedDocuments: { documentId: document._id } }
      });
    }

    // Delete document
    await FinancialDocument.deleteOne({ _id: document._id });

    // Log deletion
    const { Staff } = await import('@/lib/models/Staff');
    const staff = await Staff.findOne({ user: new Types.ObjectId(auth.userId) });
    if (staff) {
      await staff.logActivity('DOCUMENT_DELETED', 'DOCUMENT', {
        targetNumber: documentNumber,
        details: {
          documentType: document.documentType,
          total: document.total
        }
      });
    }

    return successResponse(null, 'Document deleted successfully');

  } catch (error) {
    console.error('Delete document error:', error);
    return errors.serverError();
  }
}
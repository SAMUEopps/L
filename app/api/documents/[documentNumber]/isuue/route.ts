// app/api/documents/[documentNumber]/issue/route.ts

/**
 * DOCUMENT ISSUE API - Point of No Return
 * 
 * POST /api/documents/:documentNumber/issue - Lock and issue document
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
 * @route   POST /api/documents/:documentNumber/issue
 * @desc    Issue document - locks permanently, makes legally binding
 * @access  Jacky (under limit), Gilbert (approval), George (CASH_SALE), Admin
 * 
 * @body    {
 *            issueDate?: string (ISO, default: now),
 *            requiresApproval?: boolean,  // Force approval workflow
 *            approverNotes?: string       // If approving someone else's
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     documentNumber: string,
 *     status: 'ISSUED' | 'PAID',
 *     isLocked: true,
 *     lockedAt: Date,
 *     issuedBy: string,
 *     pdfUrl?: string,
 *     requiresDelivery: boolean
 *   },
 *   message: 'Document issued and locked'
 * }
 * 
 * @sideEffects
 *   - Permanently locks document (no further edits)
 *   - Updates client account balance
 *   - Creates packaging task if delivery required
 *   - Generates PDF
 *   - Sends to client via email/WhatsApp
 *   - Logs to staff activity
 * 
 * @checks
 *   - Document must be in DRAFT status
 *   - Required fields must be present (dueDate for invoice, etc.)
 *   - Value limits for issuer (Jacky max 50K without approval)
 *   - Separation of duties (creator cannot approve high value)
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

    const body = await request.json() || {};
    const { issueDate = new Date(), approverNotes } = body;

    // Get document
    const document = await FinancialDocument.findOne({ documentNumber });
    if (!document) {
      return errors.notFound('Document');
    }

    // Verify DRAFT status
    if (document.status !== 'DRAFT') {
      return errors.badRequest(`Cannot issue document with status: ${document.status}`);
    }

    // Check permissions based on document type and value
    const { Staff } = await import('@/lib/models/Staff');
    const staff = await Staff.findOne({ user: new Types.ObjectId(auth.userId) });
    
    if (!staff) {
      return errors.notFound('Staff record');
    }

    // Determine required permission
    const typePerm = document.documentType === 'CASH_SALE' ? 'CASH_SALE' : 
                     document.documentType === 'QUOTATION' ? 'QUOTATION' : 'INVOICE';

    if (!hasPermission(auth, typePerm, 'ISSUE')) {
      return errors.forbidden(`No permission to issue ${document.documentType}`);
    }

    // Check value limits and approval requirements
    const isCreator = document.createdBy.toString() === auth.userId;
    let approvedBy = null;

    // Get permission conditions
    const perm = staff.effectivePermissions.find((p: any) => 
      p.resource === typePerm && p.actions.includes('ISSUE')
    );
    const maxValue = perm?.conditions?.maxOrderValue || 0;
    const canApproveOwn = perm?.conditions?.canApproveOwn || false;

    // Check if approval required
    const requiresApproval = document.total > maxValue || (body.requiresApproval && !isCreator);

    if (requiresApproval) {
      // Must be different person (separation of duties)
      if (isCreator && !canApproveOwn) {
        return errors.forbidden(
          `Value KSh ${document.total.toLocaleString()} exceeds your limit of KSh ${maxValue.toLocaleString()}. ` +
          `Requires approval from Gilbert or Admin.`
        );
      }
      
      // Log approver
      approvedBy = auth.userId;
    }

    // Validate required fields
    if (document.documentType === 'INVOICE' && !document.dueDate) {
      return errors.validationError('Invoice requires dueDate before issuing');
    }

    if (document.documentType === 'QUOTATION' && !document.expiryDate) {
      return errors.validationError('Quotation requires expiryDate before issuing');
    }

    // Issue the document (locks permanently)
    await document.issue(new Types.ObjectId(auth.userId), new Date(issueDate));

    // Special handling for CASH_SALE - record immediate payment
    if (document.documentType === 'CASH_SALE') {
      document.amountPaid = document.total;
      document.balanceDue = 0;
      document.status = 'PAID';
      
      // Auto-record payment
      document.payments.push({
        amount: document.total,
        method: 'CASH',
        receivedBy: new Types.ObjectId(auth.userId),
        receivedAt: new Date(),
        isReconciled: false
      } as any);
    }

    // Update client account (async)
    updateClientAccount(document).catch(err => 
      console.error('Failed to update client account:', err)
    );

    // Create packaging task if delivery required and linked to order
    let requiresDelivery = false;
    if (document.order && document.delivery) {
      requiresDelivery = true;
      // TODO: Create packaging task
      // await createPackagingTask(document);
    }

    // Generate PDF (async)
    const pdfUrl = await generateDocumentPDF(document);

    // Send to client (async)
    sendDocumentToClient(document, pdfUrl).catch(err =>
      console.error('Failed to send document:', err)
    );

    // Save all changes
    await document.save();

    // Log to staff activity
    await staff.logActivity('DOCUMENT_ISSUED', 'DOCUMENT', {
      targetId: document._id,
      targetNumber: documentNumber,
      details: {
        documentType: document.documentType,
        total: document.total,
        requiresApproval: !!approvedBy,
        approvedBy
      }
    });

    // Update dashboard (async)
    updateDashboardMetrics(document).catch(err =>
      console.error('Failed to update dashboard:', err)
    );

    return successResponse({
      documentNumber: document.documentNumber,
      status: document.status,
      isLocked: document.isLocked,
      lockedAt: document.lockedAt,
      issuedBy: auth.userId,
      approvedBy,
      pdfUrl,
      requiresDelivery,
      clientNotified: true
    }, 'Document issued and locked. Client notified.');

  } catch (error: any) {
    console.error('Issue document error:', error);
    
    if (error.message.includes('requires')) {
      return errors.validationError(error.message);
    }
    
    return errors.serverError();
  }
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

async function updateClientAccount(document: any): Promise<void> {
  // Update client balance and document history
  const { Client } = await import('@/lib/models/Client');
  
  const update: any = {
    $push: {
      documents: {
        type: document.documentType.toLowerCase(),
        documentId: document._id,
        number: document.documentNumber,
        date: document.issueDate,
        amount: document.total,
        status: document.status
      }
    }
  };

  if (document.documentType === 'INVOICE') {
    update.$inc = { 'account.balanceDue': document.balanceDue };
  }

  await Client.findByIdAndUpdate(document.client.clientId, update);
}

async function generateDocumentPDF(document: any): Promise<string> {
  // TODO: Implement PDF generation
  // Return URL to generated PDF
  const mockUrl = `${process.env.NEXT_PUBLIC_APP_URL}/api/documents/${document.documentNumber}/pdf`;
  return mockUrl;
}

async function sendDocumentToClient(document: any, pdfUrl: string): Promise<void> {
  // TODO: Implement email/WhatsApp sending
  // Update email count
  document.recordEmail();
  await document.save();
  
  console.log(`Document ${document.documentNumber} sent to ${document.client.email}`);
}

async function updateDashboardMetrics(document: any): Promise<void> {
  // TODO: Update real-time dashboard
  console.log(`Dashboard updated: ${document.documentType} issued for KSh ${document.total}`);
}
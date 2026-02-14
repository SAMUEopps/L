// app/api/documents/[documentNumber]/print/route.ts

/**
 * DOCUMENT PRINT API
 * 
 * POST /api/documents/:documentNumber/print - Record print and generate PDF
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { FinancialDocument } from '@/lib/models/FinancialDocument';
import { authenticateRequest, hasPermission } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';

interface RouteParams {
  params: { documentNumber: string };
}

/**
 * @route   POST /api/documents/:documentNumber/print
 * @desc    Generate PDF and record print event
 * @access  Any staff with READ permission for document type
 * 
 * @query   {
 *            format?: 'pdf' | 'thermal' | 'a4' (default: 'pdf'),
 *            copies?: number (default: 1),
 *            includeWatermark?: boolean (default: false for issued, true for draft)
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     documentNumber: string,
 *     pdfUrl: string,
 *     printedAt: Date,
 *     printCount: number,
 *     format: string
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

    const doc = await FinancialDocument.findOne({ documentNumber });
    if (!doc) {
      return errors.notFound('Document');
    }

    // Check read permission
    const resourceMap: any = {
      'INVOICE': 'INVOICE',
      'QUOTATION': 'QUOTATION',
      'CASH_SALE': 'CASH_SALE'
    };
    
    if (!hasPermission(auth, resourceMap[doc.documentType], 'READ')) {
      return errors.forbidden();
    }

    const { searchParams } = new URL(request.url);
    const format = searchParams.get('format') || 'pdf';
    const copies = parseInt(searchParams.get('copies') || '1');
    const includeWatermark = searchParams.get('includeWatermark') === 'true' || !doc.isLocked;

    // Generate PDF
    const pdfUrl = await generateDocumentPDF(doc, format, includeWatermark);

    // Record print event (only first print is tracked, but count all prints)
    if (!doc.printedAt) {
      doc.printedAt = new Date();
    }
    await doc.save();

    // Log activity
    const { Staff } = await import('@/lib/models/Staff');
    const staff = await Staff.findOne({ user: new Types.ObjectId(auth.userId) });
    if (staff) {
      await staff.logActivity('DOCUMENT_PRINTED', doc.documentType, {
        targetId: doc._id,
        targetNumber: doc.documentNumber,
        metadata: { format, copies }
      });
    }

    return successResponse({
      documentNumber: doc.documentNumber,
      pdfUrl,
      printedAt: doc.printedAt,
      format,
      copies,
      watermark: includeWatermark ? 'DRAFT - NOT VALID' : undefined
    }, 'Document ready for printing');

  } catch (error) {
    console.error('Print document error:', error);
    return errors.serverError();
  }
}

async function generateDocumentPDF(doc: any, format: string, watermark: boolean): Promise<string> {
  // TODO: Implement actual PDF generation
  // This would use a library like Puppeteer, jsPDF, or call a microservice
  
  const timestamp = Date.now();
  const mockUrl = `https://cdn.example.com/documents/${doc.documentNumber}_${format}_${timestamp}.pdf`;
  
  console.log(`Generated ${format} PDF for ${doc.documentNumber}${watermark ? ' with watermark' : ''}`);
  
  return mockUrl;
}
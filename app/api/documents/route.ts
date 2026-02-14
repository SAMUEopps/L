// app/api/documents/route.ts

/**
 * DOCUMENTS API - Main Routes
 * 
 * GET /api/documents - List documents with filtering
 * POST /api/documents - Create new document (DRAFT)
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { FinancialDocument } from '@/lib/models/FinancialDocument';
import { authenticateRequest, hasPermission } from '@/lib/middleware/auth';
import { successResponse, createdResponse, errors } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

// ============================================================================
// GET /api/documents - List documents
// ============================================================================

/**
 * @route   GET /api/documents
 * @desc    List all documents with advanced filtering
 * @access  All authenticated staff (filtered by role permissions)
 * 
 * @query   {
 *            type?: 'INVOICE' | 'QUOTATION' | 'CASH_SALE',
 *            status?: 'DRAFT' | 'ISSUED' | 'PAID' | 'PARTIAL' | 'OVERDUE' | 'CANCELLED',
 *            client?: string (client ID),
 *            order?: string (order ID),
 *            from?: string (ISO date),
 *            to?: string (ISO date),
 *            overdue?: boolean,
 *            unpaid?: boolean,
 *            expiringSoon?: number (days),
 *            voided?: boolean,
 *            createdBy?: string (staff ID),
 *            minAmount?: number,
 *            maxAmount?: number,
 *            search?: string (document number or client name),
 *            page?: number (default: 1),
 *            limit?: number (default: 20),
 *            sortBy?: string (default: 'createdAt'),
 *            sortOrder?: 'asc' | 'desc' (default: 'desc'),
 *            includeItems?: boolean (default: false)
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: Document[],
 *   meta: {
 *     page: number,
 *     limit: number,
 *     total: number,
 *     pages: number,
 *     summary: {
 *       totalAmount: number,
 *       totalPaid: number,
 *       totalBalance: number
 *     }
 *   }
 * }
 * 
 * @example
 * GET /api/documents?type=INVOICE&status=OVERDUE&overdue=true
 * GET /api/documents?client=507f1f77bcf86cd439439011&from=2024-01-01
 * GET /api/documents?expiringSoon=7&type=QUOTATION
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    // Authenticate
    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    // Parse query parameters
    const { searchParams } = new URL(request.url);
    
    const type = searchParams.get('type') as 'INVOICE' | 'QUOTATION' | 'CASH_SALE' | null;
    const status = searchParams.get('status') as any;
    const clientId = searchParams.get('client');
    const orderId = searchParams.get('order');
    const from = searchParams.get('from');
    const to = searchParams.get('to');
    const overdue = searchParams.get('overdue') === 'true';
    const unpaid = searchParams.get('unpaid') === 'true';
    const expiringSoon = searchParams.get('expiringSoon');
    const voided = searchParams.get('voided');
    const createdBy = searchParams.get('createdBy');
    const minAmount = searchParams.get('minAmount');
    const maxAmount = searchParams.get('maxAmount');
    const search = searchParams.get('search');
    const page = parseInt(searchParams.get('page') || '1');
    const limit = parseInt(searchParams.get('limit') || '20');
    const sortBy = searchParams.get('sortBy') || 'createdAt';
    const sortOrder = searchParams.get('sortOrder') || 'desc';
    const includeItems = searchParams.get('includeItems') === 'true';

    // Build query
    const query: any = {};

    // Role-based filtering
    const canViewAll = hasPermission(auth, 'DOCUMENT', 'READ');
    if (!canViewAll) {
      // Jacky sees INVOICE/QUOTATION, George sees CASH_SALE
      const allowedTypes = [];
      if (hasPermission(auth, 'INVOICE', 'READ')) allowedTypes.push('INVOICE');
      if (hasPermission(auth, 'QUOTATION', 'READ')) allowedTypes.push('QUOTATION');
      if (hasPermission(auth, 'CASH_SALE', 'READ')) allowedTypes.push('CASH_SALE');
      
      if (allowedTypes.length === 0) {
        return errors.forbidden();
      }
      query.documentType = { $in: allowedTypes };
    } else if (type) {
      query.documentType = type;
    }

    // Status filter
    if (status) {
      query.status = status.toUpperCase();
    }

    // Special filters
    if (overdue) {
      query.documentType = 'INVOICE';
      query.status = { $in: ['ISSUED', 'PARTIAL', 'OVERDUE'] };
      query.dueDate = { $lt: new Date() };
      query['voidInfo.isVoided'] = false;
    }

    if (unpaid) {
      query.status = { $in: ['ISSUED', 'PARTIAL', 'OVERDUE'] };
      query.balanceDue = { $gt: 0 };
      query['voidInfo.isVoided'] = false;
    }

    if (expiringSoon) {
      query.documentType = 'QUOTATION';
      query.status = 'ISSUED';
      query.expiryDate = {
        $gte: new Date(),
        $lte: new Date(Date.now() + parseInt(expiringSoon) * 24 * 60 * 60 * 1000)
      };
    }

    if (voided !== null) {
      query['voidInfo.isVoided'] = voided === 'true';
    } else {
      // Default: exclude voided unless specifically requested
      query['voidInfo.isVoided'] = false;
    }

    // Client filter
    if (clientId) {
      query['client.clientId'] = new Types.ObjectId(clientId);
    }

    // Order filter
    if (orderId) {
      query.order = new Types.ObjectId(orderId);
    }

    // Date range
    if (from || to) {
      query.createdAt = {};
      if (from) query.createdAt.$gte = new Date(from);
      if (to) query.createdAt.$lte = new Date(to);
    }

    // Creator filter
    if (createdBy) {
      query.createdBy = new Types.ObjectId(createdBy);
    }

    // Amount range
    if (minAmount || maxAmount) {
      query.total = {};
      if (minAmount) query.total.$gte = parseFloat(minAmount);
      if (maxAmount) query.total.$lte = parseFloat(maxAmount);
    }

    // Text search
    if (search) {
      const searchRegex = new RegExp(search, 'i');
      query.$or = [
        { documentNumber: searchRegex },
        { 'client.name': searchRegex },
        { 'client.email': searchRegex }
      ];
    }

    // Calculate pagination
    const skip = (page - 1) * limit;
    const sortDirection = sortOrder === 'asc' ? 1 : -1;

    // Build projection
    const projection = includeItems ? {} : { items: 0 };

    // Execute query
    const [documents, total] = await Promise.all([
      FinancialDocument.find(query)
        .select(projection)
        .populate('order', 'orderNumber')
        .populate('createdBy', 'firstName lastName')
        .sort({ [sortBy]: sortDirection })
        .skip(skip)
        .limit(limit)
        .lean(),
      FinancialDocument.countDocuments(query)
    ]);

    // Calculate summary
    const summary = await FinancialDocument.aggregate([
      { $match: query },
      {
        $group: {
          _id: null,
          totalAmount: { $sum: '$total' },
          totalPaid: { $sum: '$amountPaid' },
          totalBalance: { $sum: '$balanceDue' }
        }
      }
    ]);

    // Enrich with virtual fields
    const enrichedDocs = documents.map((doc: any) => ({
      ...doc,
      isEditable: !doc.isLocked && doc.status === 'DRAFT' && !doc.voidInfo?.isVoided,
      daysOverdue: doc.documentType === 'INVOICE' && doc.dueDate && !['PAID', 'CANCELLED'].includes(doc.status)
        ? Math.max(0, Math.ceil((Date.now() - new Date(doc.dueDate).getTime()) / (1000 * 60 * 60 * 24)))
        : null,
      paymentProgress: doc.total > 0 ? Math.round((doc.amountPaid / doc.total) * 100) : 0
    }));

    return successResponse(enrichedDocs, undefined, {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit),
      summary: summary[0] || { totalAmount: 0, totalPaid: 0, totalBalance: 0 }
    });

  } catch (error) {
    console.error('List documents error:', error);
    return errors.serverError();
  }
}

// ============================================================================
// POST /api/documents - Create new document
// ============================================================================

/**
 * @route   POST /api/documents
 * @desc    Create new document in DRAFT status
 * @access  Jacky (INVOICE/QUOTATION), George (CASH_SALE), Admin
 * 
 * @body    {
 *            documentType: 'INVOICE' | 'QUOTATION' | 'CASH_SALE',
 *            order?: string (ObjectId),           // Optional - can be standalone
 *            client: {
 *              clientId: string,
 *              name: string,
 *              address: string,
 *              phone: string,
 *              email?: string,
 *              taxId?: string,
 *              category: 'retail' | 'wholesale' | 'special'
 *            },
 *            items: [
 *              {
 *                sku: string,
 *                name: string,
 *                quantity: number,
 *                unitPrice: number,
 *                discountPercent?: number,
 *                description?: string
 *              }
 *            ],
 *            destination?: {                      // For delivery documents
 *              address: string,
 *              contactName: string,
 *              contactPhone: string,
 *              instructions?: string
 *            },
 *            dueDate?: string (ISO),              // Required for INVOICE
 *            expiryDate?: string (ISO),           // Required for QUOTATION
 *            taxRate?: number (default: 16),
 *            shippingAmount?: number,
 *            clientNotes?: string,
 *            internalNotes?: string
 *          }
 * 
 * @response 201 {
 *   success: true,
 *   data: Document,
 *   message: 'Document created in DRAFT status'
 * }
 * 
 * @sideEffects
 *   - Generates unique document number
 *   - Snapshots issuer details from current business settings
 *   - Links to order if provided
 *   - Logs to staff activity
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    // Authenticate
    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    const body = await request.json();
    const {
      documentType,
      order: orderId,
      client,
      items,
      destination,
      dueDate,
      expiryDate,
      taxRate = 16,
      shippingAmount = 0,
      clientNotes,
      internalNotes
    } = body;

    // Validation
    if (!documentType || !['INVOICE', 'QUOTATION', 'CASH_SALE'].includes(documentType)) {
      return errors.validationError('Valid documentType required: INVOICE, QUOTATION, or CASH_SALE');
    }

    if (!client || !client.clientId || !client.name || !client.address || !client.phone) {
      return errors.validationError('Complete client information required');
    }

    if (!items || !Array.isArray(items) || items.length === 0) {
      return errors.validationError('At least one item required');
    }

    // Permission check by document type
    const permissionMap: Record<string, string> = {
      'INVOICE': 'INVOICE',
      'QUOTATION': 'QUOTATION',
      'CASH_SALE': 'CASH_SALE'
    };

    if (!hasPermission(auth, permissionMap[documentType], 'CREATE')) {
      return errors.forbidden(`No permission to create ${documentType}`);
    }

    // Type-specific validation
    if (documentType === 'INVOICE' && !dueDate) {
      return errors.validationError('Invoice requires dueDate');
    }

    if (documentType === 'QUOTATION' && !expiryDate) {
      return errors.validationError('Quotation requires expiryDate');
    }

    // Validate order if provided
    let orderData = null;
    if (orderId) {
      const { Order } = await import('@/lib/models/Order');
      orderData = await Order.findById(orderId);
      
      if (!orderData) {
        return errors.notFound('Source order');
      }

      // Verify order status allows document creation
      const allowedStatuses = ['CONFIRMED', 'PACKED', 'DELIVERED', 'READY_FOR_INVOICE'];
      if (!allowedStatuses.includes(orderData.status)) {
        return errors.badRequest(`Cannot create document for order with status: ${orderData.status}`);
      }
    }

    // Get issuer snapshot (current business details)
    const issuerSnapshot = await getIssuerSnapshot();

    // Generate document number
    const documentNumber = await FinancialDocument.generateNumber(documentType);

    // Build items with line numbers
    const documentItems = items.map((item: any, index: number) => ({
      lineNumber: index + 1,
      sku: item.sku,
      name: item.name,
      description: item.description,
      quantity: item.quantity,
      unit: item.unit || 'pcs',
      unitPrice: item.unitPrice,
      discountPercent: item.discountPercent || 0,
      discountAmount: 0,
      total: 0 // Will be calculated
    }));

    // Create document
    const document = new FinancialDocument({
      documentType,
      documentNumber,
      order: orderId ? new Types.ObjectId(orderId) : undefined,
      issuer: issuerSnapshot,
      client: {
        clientId: new Types.ObjectId(client.clientId),
        name: client.name,
        address: client.address,
        phone: client.phone,
        email: client.email,
        taxId: client.taxId,
        category: client.category || 'retail'
      },
      items: documentItems,
      currency: 'KES',
      taxRate,
      shippingAmount,
      status: 'DRAFT',
      statusHistory: [{
        status: 'DRAFT',
        changedBy: new Types.ObjectId(auth.userId),
        notes: 'Document created'
      }],
      dueDate: dueDate ? new Date(dueDate) : undefined,
      expiryDate: expiryDate ? new Date(expiryDate) : undefined,
      delivery: destination ? {
        address: destination.address,
        contactName: destination.contactName,
        contactPhone: destination.contactPhone,
        instructions: destination.instructions
      } : undefined,
      clientNotes,
      internalNotes,
      createdBy: new Types.ObjectId(auth.userId),
      isLocked: false,
      amountPaid: 0,
      payments: []
    });

    // Calculate totals
    document.recalculateTotals();

    // Check value limits for creator
    if (documentType === 'INVOICE') {
      const { Staff } = await import('@/lib/models/Staff');
      const staff = await Staff.findOne({ user: new Types.ObjectId(auth.userId) });
      
      if (staff) {
        const canCreate = staff.hasPermission('INVOICE', 'CREATE', { orderValue: document.total });
        if (!canCreate) {
          return errors.forbidden(`Invoice value KSh ${document.total.toLocaleString()} exceeds your limit`);
        }
      }
    }

    await document.save();

    // Log to staff activity
    const { Staff } = await import('@/lib/models/Staff');
    const staff = await Staff.findOne({ user: new Types.ObjectId(auth.userId) });
    if (staff) {
      await staff.logActivity('DOCUMENT_CREATED', 'DOCUMENT', {
        targetId: document._id,
        targetNumber: documentNumber,
        details: {
          documentType,
          total: document.total,
          clientName: client.name
        }
      });
    }

    return createdResponse({
      _id: document._id,
      documentNumber: document.documentNumber,
      documentType: document.documentType,
      status: document.status,
      isLocked: document.isLocked,
      canEdit: true,
      canIssue: true,
      issuer: document.issuer,
      client: document.client,
      items: document.items,
      subtotal: document.subtotal,
      taxAmount: document.taxAmount,
      total: document.total,
      balanceDue: document.balanceDue,
      dueDate: document.dueDate,
      expiryDate: document.expiryDate
    }, 'Document created in DRAFT status');

  } catch (error: any) {
    console.error('Create document error:', error);
    
    if (error.message.includes('exceeds your limit')) {
      return errors.forbidden(error.message);
    }
    
    return errors.serverError();
  }
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

async function getIssuerSnapshot(): Promise<any> {
  // In production, fetch from business settings/config
  // This is a placeholder with realistic defaults
  return {
    businessName: process.env.BUSINESS_NAME || 'Malex Office Solutions',
    tradingName: process.env.BUSINESS_TRADING_NAME,
    address: process.env.BUSINESS_ADDRESS || '123 Industrial Area, Nairobi',
    city: 'Nairobi',
    country: 'Kenya',
    taxId: process.env.BUSINESS_TAX_ID || 'P051234567A',
    taxRate: 16,
    phone: process.env.BUSINESS_PHONE || '+254 700 123 456',
    email: process.env.BUSINESS_EMAIL || 'info@malex.co.ke',
    bankDetails: {
      bankName: process.env.BANK_NAME || 'Equity Bank',
      accountName: process.env.BANK_ACCOUNT_NAME || 'Malex Office Solutions Ltd',
      accountNumber: process.env.BANK_ACCOUNT_NUMBER || '1234567890',
      branchCode: process.env.BANK_BRANCH_CODE || '001',
      swiftCode: process.env.BANK_SWIFT || 'EQBLKENA'
    },
    mpesaPaybill: {
      businessNumber: process.env.MPESA_PAYBILL || '123456',
      accountNumber: 'INVOICE' // Will be replaced with actual invoice number
    }
  };
}
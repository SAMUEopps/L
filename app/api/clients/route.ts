// app/api/clients/route.ts

/**
 * CLIENTS API - Main Routes
 * 
 * GET  /api/clients - List clients with filters
 * POST /api/clients - Create new client
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Client } from '@/lib/models/Client';
import { Types } from 'mongoose';

// Response helpers
const successResponse = (data: any, status = 200) => 
  NextResponse.json({ success: true, data }, { status });

const errorResponse = (message: string, status = 400, details?: any) => 
  NextResponse.json({ success: false, error: message, details }, { status });

/**
 * @route   GET /api/clients
 * @desc    List all clients with filtering, search, and pagination
 * @access  Staff, Admin, Manager
 * 
 * Query Parameters:
 * - category: RETAIL | WHOLESALE | SPECIAL | VIP
 * - assignedTo: Staff ID
 * - flags[isSlowPayer]: true/false
 * - flags[onHold]: true/false
 * - hasBalance: true/false
 * - search: Text search (name, phone, email)
 * - trend: GROWING | STABLE | DECLINING | INACTIVE
 * - tag: Filter by tag
 * - sort: balanceDue | lastOrderDate | totalPurchases | createdAt
 * - order: asc | desc
 * - page: number (default: 1)
 * - limit: number (default: 20, max: 100)
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { searchParams } = new URL(request.url);
    
    // Build query
    const query: any = {};
    
    // Category filter
    const category = searchParams.get('category');
    if (category) query.category = category;

    // Assigned to filter
    const assignedTo = searchParams.get('assignedTo');
    if (assignedTo) query.assignedTo = new Types.ObjectId(assignedTo);

    // Flags filters
    const slowPayer = searchParams.get('flags[isSlowPayer]');
    if (slowPayer) query['flags.isSlowPayer'] = slowPayer === 'true';
    
    const onHold = searchParams.get('flags[onHold]');
    if (onHold) query['flags.onHold'] = onHold === 'true';

    // Has balance filter
    const hasBalance = searchParams.get('hasBalance');
    if (hasBalance === 'true') {
      query['account.balanceDue'] = { $gt: 0 };
    }

    // Trend filter
    const trend = searchParams.get('trend');
    if (trend) query['stats.trend'] = trend;

    // Tag filter
    const tag = searchParams.get('tag');
    if (tag) query['tags.tag'] = tag;

    // Text search
    const search = searchParams.get('search');
    if (search) {
      query.$or = [
        { name: { $regex: search, $options: 'i' } },
        { tradingName: { $regex: search, $options: 'i' } },
        { clientNumber: { $regex: search, $options: 'i' } },
        { 'phones.number': { $regex: search } },
        { emails: { $regex: search, $options: 'i' } }
      ];
    }

    // Pagination
    const page = parseInt(searchParams.get('page') || '1');
    const limit = Math.min(parseInt(searchParams.get('limit') || '20'), 100);
    const skip = (page - 1) * limit;

    // Sorting
    const sortField = searchParams.get('sort') || 'lastActivityAt';
    const sortOrder = searchParams.get('order') === 'asc' ? 1 : -1;
    const sort: any = {};
    sort[sortField] = sortOrder;

    // Execute query
    const [clients, total] = await Promise.all([
      Client.find(query)
        .select('clientNumber name tradingName category phones emails account flags stats assignedTo lastActivityAt tags')
        .populate('assignedTo', 'firstName lastName')
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .lean(),
      Client.countDocuments(query)
    ]);

    // Format response with virtuals
    const formattedClients = clients.map(client => ({
      _id: client._id,
      clientNumber: client.clientNumber,
      name: client.name,
      tradingName: client.tradingName,
      category: client.category,
      primaryPhone: client.phones?.find((p: any) => p.isPrimary) || client.phones?.[0],
      primaryEmail: client.emails?.[0],
      account: {
        balanceDue: client.account?.balanceDue || 0,
        availableCredit: client.account?.availableCredit || 0
      },
      flags: client.flags,
      stats: {
        totalOrders: client.stats?.totalOrders || 0,
        lastOrderDate: client.stats?.lastOrderDate,
        trend: client.stats?.trend || 'INACTIVE'
      },
      assignedTo: client.assignedTo ? 
        `${(client.assignedTo as any).firstName} ${(client.assignedTo as any).lastName}` : 
        'Unassigned',
      lastActivityAt: client.lastActivityAt,
      relationshipStatus: getRelationshipStatus(client),
      tags: client.tags?.map((t: any) => t.tag) || []
    }));

    // Calculate summary statistics
    const summary = await Client.aggregate([
      { $match: {} },
      {
        $group: {
          _id: null,
          totalClients: { $sum: 1 },
          totalOutstanding: { $sum: '$account.balanceDue' },
          onHoldCount: { 
            $sum: { $cond: [{ $eq: ['$flags.onHold', true] }, 1, 0] }
          },
          slowPayerCount: {
            $sum: { $cond: [{ $eq: ['$flags.isSlowPayer', true] }, 1, 0] }
          }
        }
      }
    ]);

    return successResponse({
      clients: formattedClients,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      },
      summary: summary[0] || {
        totalClients: total,
        totalOutstanding: 0,
        onHoldCount: 0,
        slowPayerCount: 0
      }
    });

  } catch (error: any) {
    console.error('Error fetching clients:', error);
    return errorResponse(error.message || 'Failed to fetch clients', 500);
  }
}

/**
 * @route   POST /api/clients
 * @desc    Create new client (full registration)
 * @access  Staff, Admin, Manager
 * 
 * Request Body: Full client registration data
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const body = await request.json();

    // Validation
    if (!body.name || body.name.trim().length < 2) {
      return errorResponse('Name is required and must be at least 2 characters', 400);
    }

    if (!body.phones || !Array.isArray(body.phones) || body.phones.length === 0) {
      return errorResponse('At least one phone number is required', 400);
    }

    if (!body.addresses || !Array.isArray(body.addresses) || body.addresses.length === 0) {
      return errorResponse('At least one address is required', 400);
    }

    // Check for duplicate phone
    for (const phone of body.phones) {
      const existing = await Client.findOne({ 'phones.number': phone.number });
      if (existing) {
        return errorResponse(`Phone number ${phone.number} already registered to ${existing.name}`, 409);
      }
    }

    // Normalize phone numbers to international format
    const normalizedPhones = body.phones.map((p: any) => ({
      ...p,
      number: normalizePhoneNumber(p.number),
      isPrimary: p.isPrimary || false,
      isVerified: false,
      whatsappEnabled: p.whatsappEnabled ?? true,
      callConsent: p.callConsent ?? true
    }));

    // Ensure at least one primary phone
    if (!normalizedPhones.some((p: any) => p.isPrimary)) {
      normalizedPhones[0].isPrimary = true;
    }

    // Process addresses
    const processedAddresses = body.addresses.map((a: any, index: number) => ({
      ...a,
      isDefault: a.isDefault || index === 0,
      active: true,
      addedAt: new Date(),
      country: a.country || 'Kenya'
    }));

    // Set defaults based on category
    const category = body.category || 'RETAIL';
    const paymentTerms = body.paymentTerms ?? (category === 'RETAIL' ? 0 : 30);
    const creditLimit = body.creditLimit ?? (category === 'RETAIL' ? 0 : 50000);

    // Create client
    const client = new Client({
      clientType: body.clientType || 'INDIVIDUAL',
      name: body.name.trim(),
      tradingName: body.tradingName?.trim(),
      contactPerson: body.contactPerson?.trim(),
      jobTitle: body.jobTitle?.trim(),
      phones: normalizedPhones,
      emails: body.emails || [],
      addresses: processedAddresses,
      category,
      industry: body.industry,
      paymentTerms,
      taxId: body.taxId,
      taxExempt: body.taxExempt || false,
      creditLimit,
      assignedTo: body.assignedTo ? new Types.ObjectId(body.assignedTo) : session.user.id,
      tags: (body.tags || []).map((tag: string) => ({
        tag,
        addedBy: new Types.ObjectId(session.user.id),
        addedAt: new Date()
      })),
      internalNotes: body.internalNotes,
      createdBy: new Types.ObjectId(session.user.id),
      account: {
        creditLimit,
        balanceDue: 0,
        availableCredit: creditLimit,
        totalPurchases: 0,
        totalPaid: 0,
        averagePaymentDays: 0,
        onTimePaymentRate: 100
      },
      flags: {
        isSlowPayer: false,
        isFrequentDisputer: false,
        frequentChanger: false,
        highMaintenance: false,
        preferred: false,
        onHold: false,
        requiresDeposit: category === 'RETAIL',
        creditSuspended: false,
        specialHandling: body.tags?.includes('Fragile handler') || false,
        autoApprove: category === 'VIP'
      },
      stats: {
        totalOrders: 0,
        totalInvoices: 0,
        totalQuotations: 0,
        acceptanceRate: 0,
        averageOrderValue: 0,
        averageItemsPerOrder: 0,
        preferredCategories: [],
        relationshipLengthDays: 0,
        ordersPerMonth: 0,
        trend: 'INACTIVE'
      },
      communications: [],
      payments: [],
      orders: [],
      documents: []
    });

    await client.save();

    // Log creation
    await client.logCommunication(
      'CALL',
      'INBOUND',
      'Client registration completed',
      new Types.ObjectId(session.user.id),
      { outcome: 'New client onboarded' }
    );

    // Return formatted response
    return successResponse({
      _id: client._id,
      clientNumber: client.clientNumber,
      clientType: client.clientType,
      name: client.name,
      tradingName: client.tradingName,
      contactPerson: client.contactPerson,
      primaryPhone: client.phones.find(p => p.isPrimary),
      primaryEmail: client.emails[0],
      defaultAddress: client.addresses.find(a => a.isDefault),
      category: client.category,
      paymentTerms: client.paymentTerms,
      account: {
        creditLimit: client.account.creditLimit,
        balanceDue: client.account.balanceDue,
        availableCredit: client.account.availableCredit,
        onTimePaymentRate: client.account.onTimePaymentRate
      },
      flags: client.flags,
      assignedTo: {
        _id: client.assignedTo,
        name: session.user.name || 'Staff'
      },
      createdAt: client.createdAt,
      relationshipStatus: 'gray'
    }, 201);

  } catch (error: any) {
    console.error('Error creating client:', error);
    if (error.code === 11000) {
      return errorResponse('Client number or phone already exists', 409);
    }
    return errorResponse(error.message || 'Failed to create client', 500);
  }
}

// Helper: Normalize phone number to +254 format
function normalizePhoneNumber(phone: string): string {
  const cleaned = phone.replace(/\s/g, '').replace(/[^\d+]/g, '');
  
  if (cleaned.startsWith('+254')) return cleaned;
  if (cleaned.startsWith('0')) return '+254' + cleaned.substring(1);
  if (cleaned.startsWith('254')) return '+' + cleaned;
  if (cleaned.length === 9) return '+254' + cleaned;
  
  return cleaned;
}

// Helper: Get relationship status color
function getRelationshipStatus(client: any): string {
  if (client.flags?.preferred) return 'gold';
  if (client.flags?.onHold) return 'red';
  if (client.flags?.isSlowPayer) return 'orange';
  if (client.stats?.trend === 'GROWING') return 'green';
  if (client.stats?.trend === 'DECLINING') return 'yellow';
  return 'gray';
}
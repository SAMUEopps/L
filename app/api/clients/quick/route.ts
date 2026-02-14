// app/api/clients/quick/route.ts

/**
 * QUICK CLIENT CREATION API
 * 
 * POST /api/clients/quick
 * Minimal data entry for walk-in customers
 */

import { NextRequest } NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Client } from '@/lib/models/Client';
import { Types } from 'mongoose';

const successResponse = (data: any, status = 200) => 
  NextResponse.json({ success: true, data }, { status });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   POST /api/clients/quick
 * @desc    Quick create client with minimal data (walk-in)
 * @access  Any staff member
 * 
 * Request Body:
 * {
 *   "name": "Mary Wanjiku",
 *   "phone": "+254723456789",
 *   "email": "optional@email.com",
 *   "address": "123 Kimathi Street, Nairobi"
 * }
 * 
 * Auto-sets:
 * - clientType: INDIVIDUAL
 * - category: RETAIL
 * - paymentTerms: 0 (cash)
 * - creditLimit: 0
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const body = await request.json();

    // Minimal validation
    if (!body.name || body.name.trim().length < 2) {
      return errorResponse('Name is required', 400);
    }

    if (!body.phone) {
      return errorResponse('Phone number is required', 400);
    }

    // Check for duplicate phone
    const existing = await Client.findOne({ 'phones.number': body.phone });
    if (existing) {
      return successResponse({
        existing: true,
        client: {
          _id: existing._id,
          clientNumber: existing.clientNumber,
          name: existing.name,
          phone: existing.phones[0]?.number
        },
        message: 'Client already exists'
      }, 200);
    }

    // Normalize phone
    const normalizedPhone = normalizePhone(body.phone);

    // Create minimal client
    const client = new Client({
      clientType: 'INDIVIDUAL',
      name: body.name.trim(),
      phones: [{
        phoneType: 'MOBILE',
        number: normalizedPhone,
        isPrimary: true,
        isVerified: false,
        whatsappEnabled: true,
        callConsent: true
      }],
      emails: body.email ? [body.email.trim()] : [],
      addresses: body.address ? [{
        addressType: 'SHIPPING',
        street: body.address,
        city: 'Nairobi',
        country: 'Kenya',
        isDefault: true,
        active: true,
        addedAt: new Date()
      }] : [],
      category: 'RETAIL',
      paymentTerms: 0,
      taxExempt: false,
      assignedTo: new Types.ObjectId(session.user.id),
      createdBy: new Types.ObjectId(session.user.id),
      internalNotes: 'Quick registration - walk-in customer'
    });

    await client.save();

    return successResponse({
      _id: client._id,
      clientNumber: client.clientNumber,
      name: client.name,
      phone: normalizedPhone,
      category: 'RETAIL',
      message: 'Client created successfully'
    }, 201);

  } catch (error: any) {
    console.error('Error in quick client creation:', error);
    return errorResponse(error.message || 'Failed to create client', 500);
  }
}

function normalizePhone(phone: string): string {
  const cleaned = phone.replace(/\s/g, '');
  if (cleaned.startsWith('+254')) return cleaned;
  if (cleaned.startsWith('0')) return '+254' + cleaned.substring(1);
  return cleaned;
}
// app/api/clients/[id]/addresses/route.ts

/**
 * CLIENT ADDRESSES API
 * 
 * POST   /api/clients/[id]/addresses - Add new address
 * PATCH  /api/clients/[id]/addresses?addressId=xxx - Update address
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Client } from '@/lib/models/Client';
import { Types } from 'mongoose';

const successResponse = (data: any, status = 200) => 
  NextResponse.json({ success: true, data }, { status });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

interface RouteParams {
  params: { id: string };
}

/**
 * @route   POST /api/clients/[id]/addresses
 * @desc    Add new address to client
 * @access  Staff, Admin, Manager
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { id } = params;
    const body = await request.json();

    if (!Types.ObjectId.isValid(id)) {
      return errorResponse('Invalid client ID', 400);
    }

    // Validation
    if (!body.street || !body.city) {
      return errorResponse('Street and city are required', 400);
    }

    if (!body.addressType || !['BILLING', 'SHIPPING', 'SHOP_A', 'SHOP_B', 'WAREHOUSE', 'RESIDENTIAL'].includes(body.addressType)) {
      return errorResponse('Valid address type required', 400);
    }

    const client = await Client.findById(id);
    if (!client) {
      return errorResponse('Client not found', 404);
    }

    // If setting as default, unset others
    if (body.isDefault) {
      client.addresses.forEach((a: any) => { if (a.isDefault) a.isDefault = false; });
    }

    // Add new address
    const newAddress = {
      _id: new Types.ObjectId(),
      addressType: body.addressType,
      label: body.label,
      attention: body.attention,
      street: body.street,
      building: body.building,
      floor: body.floor,
      unit: body.unit,
      city: body.city,
      postalCode: body.postalCode,
      county: body.county,
      country: body.country || 'Kenya',
      coordinates: body.coordinates,
      instructions: body.instructions,
      isDefault: body.isDefault || client.addresses.length === 0,
      deliveryHours: body.deliveryHours,
      accessRestrictions: body.accessRestrictions,
      active: true,
      addedAt: new Date()
    };

    client.addresses.push(newAddress);
    await client.save();

    // Log address addition
    await client.logCommunication(
      'EMAIL',
      'OUTBOUND',
      `New ${body.addressType} address added: ${body.street}, ${body.city}`,
      new Types.ObjectId(session.user.id),
      { outcome: 'Address added to profile' }
    );

    return successResponse({
      message: 'Address added successfully',
      address: newAddress,
      totalAddresses: client.addresses.length
    }, 201);

  } catch (error: any) {
    console.error('Error adding address:', error);
    return errorResponse(error.message || 'Failed to add address', 500);
  }
}

/**
 * @route   PATCH /api/clients/[id]/addresses
 * @desc    Update existing address
 * @access  Staff, Admin, Manager
 * 
 * Query: ?addressId=xxx
 */
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { id } = params;
    const { searchParams } = new URL(request.url);
    const addressId = searchParams.get('addressId');
    const body = await request.json();

    if (!Types.ObjectId.isValid(id) || !addressId) {
      return errorResponse('Invalid client ID or address ID', 400);
    }

    const client = await Client.findById(id);
    if (!client) {
      return errorResponse('Client not found', 404);
    }

    const address = client.addresses.id(addressId);
    if (!address) {
      return errorResponse('Address not found', 404);
    }

    // Update fields
    const updatableFields = [
      'addressType', 'label', 'attention', 'street', 'building',
      'floor', 'unit', 'city', 'postalCode', 'county', 'country',
      'coordinates', 'instructions', 'deliveryHours', 'accessRestrictions',
      'active', 'isDefault'
    ];

    for (const field of updatableFields) {
      if (body[field] !== undefined) {
        address[field] = body[field];
      }
    }

    // If setting as default, unset others
    if (body.isDefault === true) {
      client.addresses.forEach((a: any) => {
        if (a._id.toString() !== addressId) a.isDefault = false;
      });
    }

    await client.save();

    return successResponse({
      message: 'Address updated successfully',
      address: address.toObject()
    });

  } catch (error: any) {
    console.error('Error updating address:', error);
    return errorResponse(error.message || 'Failed to update address', 500);
  }
}
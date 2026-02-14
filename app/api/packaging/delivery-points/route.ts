// app/api/packaging/delivery-points/route.ts

/**
 * DELIVERY POINTS API
 * 
 * GET  /api/packaging/delivery-points - List delivery points
 * POST /api/packaging/delivery-points - Create new delivery point
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { DeliveryPoint } from '@/lib/models/PackagingFlow';
import { Client } from '@/lib/models/Client';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

// ============================================================================
// GET /api/packaging/delivery-points - List delivery points
// ============================================================================

/**
 * @route   GET /api/packaging/delivery-points
 * @desc    Get delivery points with filtering
 * @access  Authenticated staff
 * 
 * @query   {
 *            client?: string (ObjectId),
 *            type?: 'OWN_SHOP' | 'CLIENT_OFFICE' | 'WAREHOUSE' | 'RESIDENTIAL' | 'CONSTRUCTION_SITE',
 *            isDefault?: 'true' | 'false',
 *            isActive?: 'true' | 'false',
 *            city?: string,
 *            page?: number,
 *            limit?: number
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     deliveryPoints: IDeliveryPoint[],
 *     pagination: {...}
 *   }
 * }
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { searchParams } = new URL(request.url);
    
    const query: any = {};

    // Filter by client
    if (searchParams.get('client')) {
      query.client = new Types.ObjectId(searchParams.get('client')!);
    }

    // Filter by type
    if (searchParams.get('type')) {
      query.type = searchParams.get('type');
    }

    // Filter by default status
    if (searchParams.get('isDefault')) {
      query.isDefault = searchParams.get('isDefault') === 'true';
    }

    // Filter by active status
    if (searchParams.get('isActive')) {
      query.isActive = searchParams.get('isActive') === 'true';
    } else {
      query.isActive = true; // Default to active only
    }

    // Filter by city
    if (searchParams.get('city')) {
      query['address.city'] = { $regex: searchParams.get('city'), $options: 'i' };
    }

    // Pagination
    const page = parseInt(searchParams.get('page') || '1');
    const limit = parseInt(searchParams.get('limit') || '20');
    const skip = (page - 1) * limit;

    const [points, total] = await Promise.all([
      DeliveryPoint.find(query)
        .populate('client', 'name phone email category')
        .sort({ isDefault: -1, name: 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      DeliveryPoint.countDocuments(query)
    ]);

    // Add computed fields
    const formattedPoints = points.map((point: any) => ({
      ...point,
      isDeliverableNow: checkDeliverableHours(point.access?.deliveryHours),
      deliveryScore: calculateDeliveryScore(point.deliveryHistory)
    }));

    return successResponse({
      deliveryPoints: formattedPoints,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });

  } catch (error: any) {
    console.error('Error fetching delivery points:', error);
    return errorResponse(error.message || 'Failed to fetch delivery points', 500);
  }
}

// ============================================================================
// POST /api/packaging/delivery-points - Create delivery point
// ============================================================================

/**
 * @route   POST /api/packaging/delivery-points
 * @desc    Create new delivery point for a client
 * @access  Sales, Admin, Manager
 * 
 * @body    {
 *            client: string (ObjectId),
 *            name: string,
 *            type: string,
 *            address: {
 *              street: string,
 *              building?: string,
 *              floor?: string,
 *              city: string,
 *              coordinates?: { lat, lng }
 *            },
 *            contact: {
 *              name: string,
 *              phone: string,
 *              email?: string
 *            },
 *            access?: {
 *              gateCode?: string,
 *              deliveryHours?: object,
 *              ...
 *            },
 *            isDefault?: boolean,
 *            specialInstructions?: string
 *          }
 * 
 * @response 201 {
 *   success: true,
 *   data: { deliveryPoint: IDeliveryPoint }
 * }
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const allowedRoles = ['sales', 'admin', 'manager', 'packaging'];
    if (!allowedRoles.includes(session.user.role)) {
      return errorResponse('Not authorized to create delivery points', 403);
    }

    const body = await request.json();

    // Validate client exists
    const client = await Client.findById(body.client);
    if (!client) {
      return errorResponse('Client not found', 404);
    }

    // Validate required fields
    if (!body.name || !body.type || !body.address?.street || !body.address?.city) {
      return errorResponse('Name, type, street address, and city are required', 400);
    }

    // If setting as default, unset other defaults for this client
    if (body.isDefault) {
      await DeliveryPoint.updateMany(
        { client: new Types.ObjectId(body.client), isDefault: true },
        { isDefault: false }
      );
    }

    // Validate coordinates if provided
    if (body.address.coordinates) {
      const { lat, lng } = body.address.coordinates;
      if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        return errorResponse('Invalid coordinates', 400);
      }
    }

    const deliveryPoint = new DeliveryPoint({
      client: new Types.ObjectId(body.client),
      name: body.name,
      type: body.type,
      address: {
        street: body.address.street,
        building: body.address.building,
        floor: body.address.floor,
        unit: body.address.unit,
        city: body.address.city,
        county: body.address.county,
        postalCode: body.address.postalCode,
        country: body.address.country || 'Kenya',
        coordinates: body.address.coordinates
      },
      contact: {
        name: body.contact?.name || client.name,
        phone: body.contact?.phone || client.phone,
        alternativePhone: body.contact?.alternativePhone,
        email: body.contact?.email || client.email
      },
      access: {
        gateCode: body.access?.gateCode,
        securityCall: body.access?.securityCall,
        callBeforeArrival: body.access?.callBeforeArrival,
        parkingInstructions: body.access?.parkingInstructions,
        deliveryHours: body.access?.deliveryHours || getDefaultDeliveryHours(),
        restrictedAccess: body.access?.restrictedAccess,
        accessNotes: body.access?.accessNotes
      },
      isDefault: body.isDefault || false,
      isActive: true,
      requiresSpecialHandling: body.requiresSpecialHandling || false,
      specialInstructions: body.specialInstructions,
      deliveryHistory: {
        successfulDeliveries: 0,
        failedAttempts: 0,
        averageDeliveryTimeMinutes: 0
      }
    });

    await deliveryPoint.save();

    const populatedPoint = await DeliveryPoint.findById(deliveryPoint._id)
      .populate('client', 'name phone email');

    return successResponse({
      deliveryPoint: populatedPoint,
      message: 'Delivery point created successfully'
    }, 201);

  } catch (error: any) {
    console.error('Error creating delivery point:', error);
    return errorResponse(error.message || 'Failed to create delivery point', 500);
  }
}

// Helper functions
function checkDeliverableHours(hours: any): boolean {
  if (!hours) return true;
  
  const now = new Date();
  const day = now.toLocaleDateString('en-US', { weekday: 'lowercase' });
  const currentTime = now.getHours() * 60 + now.getMinutes();
  
  const todayHours = hours[day];
  if (!todayHours) return false;
  
  const [startH, startM] = todayHours.start.split(':').map(Number);
  const [endH, endM] = todayHours.end.split(':').map(Number);
  
  const startMinutes = startH * 60 + startM;
  const endMinutes = endH * 60 + endM;
  
  return currentTime >= startMinutes && currentTime <= endMinutes;
}

function calculateDeliveryScore(history: any): number {
  if (!history || history.successfulDeliveries === 0) return 100;
  
  const total = history.successfulDeliveries + history.failedAttempts;
  if (total === 0) return 100;
  
  return Math.round((history.successfulDeliveries / total) * 100);
}

function getDefaultDeliveryHours() {
  return {
    monday: { start: '09:00', end: '17:00' },
    tuesday: { start: '09:00', end: '17:00' },
    wednesday: { start: '09:00', end: '17:00' },
    thursday: { start: '09:00', end: '17:00' },
    friday: { start: '09:00', end: '17:00' },
    saturday: { start: '09:00', end: '13:00' },
    sunday: { start: '00:00', end: '00:00' }
  };
}
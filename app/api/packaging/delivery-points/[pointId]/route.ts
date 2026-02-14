// app/api/packaging/delivery-points/[pointId]/route.ts

/**
 * SINGLE DELIVERY POINT API
 * 
 * GET    /api/packaging/delivery-points/:pointId - Get details
 * PUT    /api/packaging/delivery-points/:pointId - Update
 * DELETE /api/packaging/delivery-points/:pointId - Deactivate
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { DeliveryPoint } from '@/lib/models/PackagingFlow';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

// ============================================================================
// GET /api/packaging/delivery-points/:pointId
// ============================================================================

/**
 * @route   GET /api/packaging/delivery-points/:pointId
 * @desc    Get single delivery point details
 * @access  Authenticated staff
 */
export async function GET(
  request: NextRequest,
  { params }: { params: { pointId: string } }
) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const point = await DeliveryPoint.findById(params.pointId)
      .populate('client', 'name phone email category');

    if (!point) {
      return errorResponse('Delivery point not found', 404);
    }

    // Add computed fields
    const formattedPoint = {
      ...point.toObject(),
      isDeliverableNow: checkDeliverableHours(point.access?.deliveryHours),
      fullAddress: formatFullAddress(point.address),
      riskLevel: calculateRiskLevel(point.deliveryHistory)
    };

    return successResponse({ deliveryPoint: formattedPoint });

  } catch (error: any) {
    console.error('Error fetching delivery point:', error);
    return errorResponse(error.message || 'Failed to fetch delivery point', 500);
  }
}

// ============================================================================
// PUT /api/packaging/delivery-points/:pointId
// ============================================================================

/**
 * @route   PUT /api/packaging/delivery-points/:pointId
 * @desc    Update delivery point
 * @access  Sales (own clients), Admin, Manager
 */
export async function PUT(
  request: NextRequest,
  { params }: { params: { pointId: string } }
) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const point = await DeliveryPoint.findById(params.pointId);
    if (!point) {
      return errorResponse('Delivery point not found', 404);
    }

    // Authorization check
    const isAuthorized = 
      session.user.role === 'admin' || 
      session.user.role === 'manager' ||
      (session.user.role === 'sales' && point.client.toString() === session.user.clientId);

    if (!isAuthorized) {
      return errorResponse('Not authorized to update this delivery point', 403);
    }

    const body = await request.json();

    // If setting as default, unset others
    if (body.isDefault && !point.isDefault) {
      await DeliveryPoint.updateMany(
        { client: point.client, isDefault: true },
        { isDefault: false }
      );
    }

    // Update fields
    const updates: any = {};
    
    if (body.name) updates.name = body.name;
    if (body.type) updates.type = body.type;
    if (body.address) updates.address = { ...point.address, ...body.address };
    if (body.contact) updates.contact = { ...point.contact, ...body.contact };
    if (body.access) updates.access = { ...point.access, ...body.access };
    if (body.isDefault !== undefined) updates.isDefault = body.isDefault;
    if (body.isActive !== undefined) updates.isActive = body.isActive;
    if (body.requiresSpecialHandling !== undefined) updates.requiresSpecialHandling = body.requiresSpecialHandling;
    if (body.specialInstructions !== undefined) updates.specialInstructions = body.specialInstructions;

    const updatedPoint = await DeliveryPoint.findByIdAndUpdate(
      params.pointId,
      updates,
      { new: true, runValidators: true }
    ).populate('client', 'name phone email');

    return successResponse({
      deliveryPoint: updatedPoint,
      message: 'Delivery point updated successfully'
    });

  } catch (error: any) {
    console.error('Error updating delivery point:', error);
    return errorResponse(error.message || 'Failed to update delivery point', 500);
  }
}

// ============================================================================
// DELETE /api/packaging/delivery-points/:pointId
// ============================================================================

/**
 * @route   DELETE /api/packaging/delivery-points/:pointId
 * @desc    Deactivate delivery point (soft delete)
 * @access  Admin, Manager
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: { pointId: string } }
) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    if (!['admin', 'manager'].includes(session.user.role)) {
      return errorResponse('Only managers can deactivate delivery points', 403);
    }

    const point = await DeliveryPoint.findById(params.pointId);
    if (!point) {
      return errorResponse('Delivery point not found', 404);
    }

    // Soft delete - mark as inactive
    point.isActive = false;
    point.isDefault = false;
    await point.save();

    // If this was default, set another as default if available
    if (point.isDefault) {
      const alternative = await DeliveryPoint.findOne({ 
        client: point.client, 
        isActive: true,
        _id: { $ne: point._id }
      });
      if (alternative) {
        alternative.isDefault = true;
        await alternative.save();
      }
    }

    return successResponse({
      message: 'Delivery point deactivated successfully',
      deactivatedId: params.pointId
    });

  } catch (error: any) {
    console.error('Error deactivating delivery point:', error);
    return errorResponse(error.message || 'Failed to deactivate delivery point', 500);
  }
}

// Helper functions
function checkDeliverableHours(hours: any): boolean {
  if (!hours) return true;
  const now = new Date();
  const day = now.toLocaleDateString('en-US', { weekday: 'lowercase' });
  const todayHours = hours[day];
  if (!todayHours) return false;
  
  const [h, m] = now.toTimeString().split(':').map(Number);
  const current = h * 60 + m;
  const [startH, startM] = todayHours.start.split(':').map(Number);
  const [endH, endM] = todayHours.end.split(':').map(Number);
  
  return current >= (startH * 60 + startM) && current <= (endH * 60 + endM);
}

function formatFullAddress(address: any): string {
  const parts = [
    address.street,
    address.building,
    address.floor,
    address.city,
    address.county,
    address.country
  ].filter(Boolean);
  return parts.join(', ');
}

function calculateRiskLevel(history: any): 'LOW' | 'MEDIUM' | 'HIGH' {
  if (!history || history.failedAttempts === 0) return 'LOW';
  const rate = history.failedAttempts / (history.successfulDeliveries + history.failedAttempts);
  if (rate > 0.3) return 'HIGH';
  if (rate > 0.1) return 'MEDIUM';
  return 'LOW';
}
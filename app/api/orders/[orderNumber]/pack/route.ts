// app/api/orders/[orderNumber]/pack/route.ts

/**
 * START PACKING API
 * 
 * POST /api/orders/:orderNumber/pack
 * Transitions: CONFIRMED → PACKING
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Order } from '@/lib/models/Order';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   POST /api/orders/:orderNumber/pack
 * @desc    Start packaging workflow for order
 * @access  Packaging staff, Admin
 */
export async function POST(
  request: NextRequest,
  { params }: { params: { orderNumber: string } }
) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const allowedRoles = ['packaging', 'admin', 'manager'];
    if (!allowedRoles.includes(session.user.role)) {
      return errorResponse('Only packaging staff can start packing', 403);
    }

    const order = await Order.findOne({ orderNumber: params.orderNumber });
    if (!order) {
      return errorResponse('Order not found', 404);
    }

    if (order.status !== 'CONFIRMED') {
      return errorResponse(`Order must be CONFIRMED to start packing (current: ${order.status})`, 409);
    }

    const userId = session.user.id;

    // Update status
    order.status = 'PACKING';
    order.assignedTo = new Types.ObjectId(userId);
    order.statusHistory.push({
      status: 'PACKING',
      changedBy: new Types.ObjectId(userId),
      reason: 'Packaging started'
    });

    order.addSystemMessage(`Packaging started by staff`);

    await order.save();

    const populatedOrder = await Order.findById(order._id)
      .populate('client', 'name phone')
      .populate('assignedTo', 'firstName lastName')
      .populate('items.product', 'sku name photos');

    console.log(`[TimeLog] PACKING_STARTED: ${params.orderNumber} by ${userId}`);

    return successResponse({
      order: populatedOrder,
      message: 'Packaging workflow started'
    });

  } catch (error: any) {
    console.error('Error starting packing:', error);
    return errorResponse(error.message || 'Failed to start packing', 500);
  }
}
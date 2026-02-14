// app/api/orders/[orderNumber]/complete/route.ts

/**
 * COMPLETE ORDER API
 * 
 * POST /api/orders/:orderNumber/complete
 * Transitions: DELIVERED → COMPLETED
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Order } from '@/lib/models/Order';
import { Client } from '@/lib/models/Client';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   POST /api/orders/:orderNumber/complete
 * @desc    Complete order (payment settled, closed)
 * @access  Finance, Admin
 * 
 * @body    {
 *            finalPayment?: {
 *              method: string,
 *              amount: number,
 *              reference?: string
 *            }
 *          }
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

    const allowedRoles = ['finance', 'admin', 'manager'];
    if (!allowedRoles.includes(session.user.role)) {
      return errorResponse('Only finance staff can complete orders', 403);
    }

    const order = await Order.findOne({ orderNumber: params.orderNumber });
    if (!order) {
      return errorResponse('Order not found', 404);
    }

    if (order.status !== 'DELIVERED') {
      return errorResponse(`Order must be DELIVERED before completion (current: ${order.status})`, 409);
    }

    const body = await request.json();
    const userId = session.user.id;

    // Add final payment if provided
    if (body.finalPayment) {
      order.payments.push({
        method: body.finalPayment.method,
        reference: body.finalPayment.reference,
        amount: body.finalPayment.amount,
        paidAt: new Date(),
        verifiedBy: new Types.ObjectId(userId)
      });
      
      order.balance = Math.max(0, order.balance - body.finalPayment.amount);
    }

    // Check if fully paid
    if (order.balance > 0) {
      return errorResponse(
        `Cannot complete: Balance still due (${order.balance}). Record payment first.`,
        400
      );
    }

    order.status = 'COMPLETED';
    order.statusHistory.push({
      status: 'COMPLETED',
      changedBy: new Types.ObjectId(userId),
      reason: 'Order completed - payment settled'
    });

    order.addSystemMessage('Order completed and closed');

    await order.save();

    // Update client statistics
    await Client.findByIdAndUpdate(order.client, {
      $inc: {
        totalOrders: 1,
        totalSpent: order.total
      },
      $set: { lastOrderDate: new Date() }
    });

    // Notify Documents to mark invoices as paid
    try {
      await fetch(`${process.env.NEXT_PUBLIC_API_URL}/api/documents/_order-update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: order._id,
          orderNumber: order.orderNumber,
          status: 'COMPLETED',
          action: 'mark_paid'
        })
      });
    } catch (err) {
      console.log('Documents notification failed:', err);
    }

    const populatedOrder = await Order.findById(order._id)
      .populate('client', 'name phone')
      .populate('createdBy', 'firstName lastName');

    return successResponse({
      order: populatedOrder,
      message: 'Order completed successfully'
    });

  } catch (error: any) {
    console.error('Error completing order:', error);
    return errorResponse(error.message || 'Failed to complete order', 500);
  }
}
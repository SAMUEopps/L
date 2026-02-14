// app/api/orders/[orderNumber]/cancel/route.ts

/**
 * CANCEL ORDER API
 * 
 * POST /api/orders/:orderNumber/cancel
 * Transitions: Any (except DELIVERED/COMPLETED) → CANCELLED
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Order } from '@/lib/models/Order';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   POST /api/orders/:orderNumber/cancel
 * @desc    Cancel order and release reserved stock
 * @access  Creator (DRAFT only), Manager, Admin
 * 
 * @body    {
 *            reason: string (required),
 *            voidDocuments?: boolean (default: true)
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

    const order = await Order.findOne({ orderNumber: params.orderNumber });
    if (!order) {
      return errorResponse('Order not found', 404);
    }

    // Cannot cancel delivered or completed orders
    if (['DELIVERED', 'COMPLETED'].includes(order.status)) {
      return errorResponse('Cannot cancel delivered or completed orders', 409);
    }

    // Authorization check
    const userId = session.user.id;
    const userRole = session.user.role;
    const isCreator = order.createdBy.toString() === userId;
    
    // Creator can only cancel DRAFT orders
    if (isCreator && order.status !== 'DRAFT') {
      return errorResponse('Only managers can cancel confirmed+ orders', 403);
    }
    
    // Non-creators need manager/admin role
    if (!isCreator && !['manager', 'admin'].includes(userRole)) {
      return errorResponse('Not authorized to cancel this order', 403);
    }

    const body = await request.json();
    if (!body.reason || body.reason.trim().length < 10) {
      return errorResponse('Cancellation reason required (min 10 characters)', 400);
    }

    // Release reserved stock
    const Product = (await import('@/lib/models/PriceList')).Product;
    
    for (const item of order.items) {
      if (item.reservedQuantity > 0) {
        const product = await Product.findById(item.product);
        if (product) {
          await product.releaseStock(item.reservedQuantity);
        }
        item.reservedQuantity = 0;
      }
    }

    order.status = 'CANCELLED';
    order.cancellationReason = body.reason;
    order.isLocked = true;
    
    order.statusHistory.push({
      status: 'CANCELLED',
      changedBy: new Types.ObjectId(userId),
      reason: body.reason
    });

    order.addSystemMessage(`Order cancelled: ${body.reason}`);

    await order.save();

    // Void any generated documents if requested
    if (body.voidDocuments !== false && order.generatedDocuments.length > 0) {
      try {
        for (const doc of order.generatedDocuments) {
          await fetch(`${process.env.NEXT_PUBLIC_API_URL}/api/documents/${doc.number}/void`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              reason: `Order cancelled: ${body.reason}`
            })
          });
        }
      } catch (err) {
        console.log('Document voiding failed:', err);
      }
    }

    const populatedOrder = await Order.findById(order._id)
      .populate('client', 'name phone');

    return successResponse({
      order: populatedOrder,
      message: 'Order cancelled successfully'
    });

  } catch (error: any) {
    console.error('Error cancelling order:', error);
    return errorResponse(error.message || 'Failed to cancel order', 500);
  }
}
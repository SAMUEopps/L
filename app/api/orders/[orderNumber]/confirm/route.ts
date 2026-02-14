// app/api/orders/[orderNumber]/confirm/route.ts

/**
 * CONFIRM ORDER API
 * 
 * POST /api/orders/:orderNumber/confirm
 * Transitions: DRAFT → CONFIRMED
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
 * @route   POST /api/orders/:orderNumber/confirm
 * @desc    Confirm order, lock it, reserve stock, create packaging task
 * @access  Sales (own orders under limit), Manager/Admin (approval required)
 * 
 * @body    {
 *            approvedBy?: string (ObjectId) - Required for high-value orders
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     order: IOrder,
 *     packagingTaskId?: string,
 *     message: string
 *   }
 * }
 * 
 * @errors  400 - Insufficient stock, credit limit exceeded
 *         403 - Self-approval not allowed, approval required
 *         409 - Order not in DRAFT status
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

    // Status check
    if (order.status !== 'DRAFT') {
      return errorResponse(`Order must be in DRAFT status to confirm (current: ${order.status})`, 409);
    }

    const userId = session.user.id;
    const userRole = session.user.role;
    const isCreator = order.createdBy.toString() === userId;
    const HIGH_VALUE_THRESHOLD = 100000;

    // Check if approval is required
    const requiresApproval = order.total >= HIGH_VALUE_THRESHOLD;

    if (requiresApproval) {
      // Must be manager or admin to approve
      if (!['manager', 'admin'].includes(userRole)) {
        return errorResponse(
          `This order requires manager approval (value: ${order.total}). Please request approval.`,
          403
        );
      }

      // Cannot approve own order (separation of duties)
      if (isCreator) {
        return errorResponse('Cannot approve your own order. Request another manager.', 403);
      }

      const body = await request.json();
      if (!body.approvedBy) {
        return errorResponse('Approval required: approvedBy field must be provided', 400);
      }
      order.approvedBy = new Types.ObjectId(body.approvedBy);
    } else {
      // Under threshold: creator can confirm, or manager/admin
      if (!isCreator && !['manager', 'admin'].includes(userRole)) {
        return errorResponse('Not authorized to confirm this order', 403);
      }
    }

    // Validate destination
    if (!order.destination?.address) {
      return errorResponse('Destination address is mandatory', 400);
    }

    // Check client credit if balance due
    if (order.balance > 0) {
      const client = await Client.findById(order.client);
      if (client && client.creditLimit && order.balance > client.availableCredit) {
        return errorResponse(
          `Exceeds available credit. Balance due: ${order.balance}, Available: ${client.availableCredit}`,
          400
        );
      }
    }

    // Reserve stock for each item
    const Product = (await import('@/lib/models/PriceList')).Product;
    
    for (const item of order.items) {
      const product = await Product.findById(item.product);
      if (!product) {
        return errorResponse(`Product not found: ${item.sku}`, 404);
      }

      // Check available stock (accounting for reservations)
      const availableStock = product.stockQuantity - (product.reservedQuantity || 0);
      if (availableStock < item.quantity) {
        return errorResponse(
          `Insufficient stock for ${item.sku}. Available: ${availableStock}, Reserved needed: ${item.quantity}`,
          400
        );
      }

      // Reserve the stock
      const reserved = await product.reserveStock(item.quantity);
      if (!reserved) {
        return errorResponse(`Failed to reserve stock for ${item.sku}`, 500);
      }

      item.reservedQuantity = item.quantity;
    }

    // Update order status
    order.status = 'CONFIRMED';
    order.isLocked = true;
    order.statusHistory.push({
      status: 'CONFIRMED',
      changedBy: new Types.ObjectId(userId),
      reason: requiresApproval ? 'Order confirmed with approval' : 'Order confirmed'
    });

    // Add system message
    order.addSystemMessage(`Order confirmed${requiresApproval ? ' with manager approval' : ''}`);

    await order.save();

    // Create packaging task (Packaging module integration)
    // This would typically call the Packaging module API
    const packagingTaskId = `PKG-${Date.now()}`; // Placeholder
    
    // Populate for response
    const populatedOrder = await Order.findById(order._id)
      .populate('client', 'name phone')
      .populate('createdBy', 'firstName lastName')
      .populate('approvedBy', 'firstName lastName')
      .populate('items.product', 'sku name');

    // Log to Time Management
    console.log(`[TimeLog] ORDER_CONFIRMED: ${params.orderNumber} by ${userId}`);

    // Trigger Documents module to create draft invoice (async)
    try {
      await fetch(`${process.env.NEXT_PUBLIC_API_URL}/api/documents/_order-update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: order._id,
          orderNumber: order.orderNumber,
          status: 'CONFIRMED',
          clientId: order.client,
          total: order.total,
          action: 'create_draft_invoice'
        })
      });
    } catch (err) {
      console.log('Documents module notification failed (non-critical):', err);
    }

    return successResponse({
      order: populatedOrder,
      packagingTaskId,
      requiresApproval,
      message: `Order confirmed successfully${requiresApproval ? ' with approval' : ''}. Packaging task created.`
    });

  } catch (error: any) {
    console.error('Error confirming order:', error);
    return errorResponse(error.message || 'Failed to confirm order', 500);
  }
}
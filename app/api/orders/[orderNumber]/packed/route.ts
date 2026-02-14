// app/api/orders/[orderNumber]/packed/route.ts

/**
 * MARK PACKED API
 * 
 * POST /api/orders/:orderNumber/packed
 * Transitions: PACKING → PACKED (when all items verified)
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Order } from '@/lib/models/Order';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   POST /api/orders/:orderNumber/packed
 * @desc    Mark order as fully packed (all items verified)
 * @access  Packaging staff, Admin
 * 
 * @body    {
 *            verifiedBy: string (ObjectId),
 *            packagingNotes?: string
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

    if (order.status !== 'PACKING') {
      return errorResponse(`Order must be in PACKING status (current: ${order.status})`, 409);
    }

    // Check if all items are verified
    const unverifiedItems = order.items.filter(item => !item.verified.scanned);
    if (unverifiedItems.length > 0) {
      return errorResponse(
        `Cannot mark as packed: ${unverifiedItems.length} items not verified. Use verify endpoint first.`,
        400,
        { unverifiedItems: unverifiedItems.map(i => ({ sku: i.sku, name: i.name })) }
      );
    }

    const body = await request.json();
    const userId = session.user.id;

    order.status = 'PACKED';
    order.statusHistory.push({
      status: 'PACKED',
      changedBy: new Types.ObjectId(userId),
      reason: body.packagingNotes || 'All items verified and packed'
    });

    order.addSystemMessage(`Order packed and ready for delivery: ${body.packagingNotes || ''}`);

    await order.save();

    // Notify Documents module that invoice can be finalized
    try {
      await fetch(`${process.env.NEXT_PUBLIC_API_URL}/api/documents/_order-update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: order._id,
          orderNumber: order.orderNumber,
          status: 'PACKED',
          action: 'finalize_invoice'
        })
      });
    } catch (err) {
      console.log('Documents notification failed:', err);
    }

    const populatedOrder = await Order.findById(order._id)
      .populate('client', 'name phone')
      .populate('items.product', 'sku name');

    return successResponse({
      order: populatedOrder,
      message: 'Order marked as packed. Ready for delivery assignment.'
    });

  } catch (error: any) {
    console.error('Error marking packed:', error);
    return errorResponse(error.message || 'Failed to mark as packed', 500);
  }
}
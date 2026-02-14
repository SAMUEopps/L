// app/api/orders/[orderNumber]/deliver/route.ts

/**
 * DELIVER ORDER API
 * 
 * POST /api/orders/:orderNumber/deliver
 * Transitions: PACKED → DELIVERED
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Order } from '@/lib/models/Order';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   POST /api/orders/:orderNumber/deliver
 * @desc    Mark order as delivered to client
 * @access  Delivery staff, Admin, Manager
 * 
 * @body    {
 *            deliveredBy?: string (ObjectId), // Defaults to current user
 *            recipientName?: string,          // Who received the order
 *            recipientPhone?: string,         // Contact of recipient
 *            recipientSignature?: string,     // Base64 signature image
 *            deliveryNotes?: string,          // Any issues or notes
 *            proofOfDelivery?: string,        // Photo URL of delivered items
 *            actualDeliveryLocation?: {       // GPS coordinates if different
 *              lat: number,
 *              lng: number
 *            }
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     order: IOrder,
 *     message: string,
 *     nextSteps: string[]
 *   }
 * }
 * 
 * @errors  400 - Invalid input, already delivered
 *         403 - Not authorized (not assigned driver)
 *         404 - Order not found
 *         409 - Order not in PACKED status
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

    // Find order
    const order = await Order.findOne({ orderNumber: params.orderNumber });
    if (!order) {
      return errorResponse('Order not found', 404);
    }

    // Status check - must be PACKED to deliver
    if (order.status !== 'PACKED') {
      return errorResponse(
        `Order must be PACKED before delivery (current status: ${order.status})`,
        409,
        { 
          currentStatus: order.status,
          requiredStatus: 'PACKED',
          hint: order.status === 'DELIVERED' ? 'Order already delivered' : 
                order.status === 'CONFIRMED' ? 'Start packing first' :
                order.status === 'PACKING' ? 'Complete packing verification first' : undefined
        }
      );
    }

    const userId = session.user.id;
    const userRole = session.user.role;

    // Authorization: Delivery staff, admin, manager, or assigned driver
    const isAssignedDriver = order.assignedTo?.toString() === userId;
    const isAuthorized = 
      isAssignedDriver || 
      ['delivery', 'admin', 'manager'].includes(userRole);

    if (!isAuthorized) {
      return errorResponse(
        'Not authorized to deliver this order. Must be assigned driver or delivery staff.',
        403
      );
    }

    const body = await request.json();

    // Validate recipient info
    if (!body.recipientName && !body.proofOfDelivery) {
      return errorResponse(
        'Recipient name or proof of delivery photo is required',
        400
      );
    }

    // Update order status
    order.status = 'DELIVERED';
    order.actualDeliveryDate = new Date();
    
    // Set or update assigned driver
    if (body.deliveredBy) {
      order.assignedTo = new Types.ObjectId(body.deliveredBy);
    } else if (!order.assignedTo) {
      order.assignedTo = new Types.ObjectId(userId);
    }

    // Add to status history
    order.statusHistory.push({
      status: 'DELIVERED',
      changedBy: new Types.ObjectId(userId),
      changedAt: new Date(),
      reason: `Delivered to ${body.recipientName || 'client'}`
    });

    // Create delivery message with full details
    const deliveryMessage = {
      from: new Types.ObjectId(userId),
      fromModel: 'Staff',
      text: `Order delivered successfully.
Recipient: ${body.recipientName || 'N/A'}
${body.recipientPhone ? `Contact: ${body.recipientPhone}` : ''}
${body.deliveryNotes ? `Notes: ${body.deliveryNotes}` : ''}`,
      isInternal: false, // Client-visible
      messageType: 'delivery_note',
      attachments: body.proofOfDelivery ? [body.proofOfDelivery] : [],
      timestamp: new Date()
    } as any;

    order.messages.push(deliveryMessage);

    // Store delivery metadata if provided
    if (body.recipientSignature || body.actualDeliveryLocation) {
      (order as any).deliveryDetails = {
        recipientName: body.recipientName,
        recipientPhone: body.recipientPhone,
        recipientSignature: body.recipientSignature,
        proofOfDelivery: body.proofOfDelivery,
        actualLocation: body.actualDeliveryLocation,
        deliveredAt: new Date(),
        deliveredBy: order.assignedTo
      };
    }

    await order.save();

    // Notify Documents module that delivery is complete
    try {
      await fetch(`${process.env.NEXT_PUBLIC_API_URL}/api/documents/_order-update`, {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          'X-Internal-API-Key': process.env.INTERNAL_API_KEY || ''
        },
        body: JSON.stringify({
          orderId: order._id,
          orderNumber: order.orderNumber,
          status: 'DELIVERED',
          action: 'delivery_confirmed',
          deliveredAt: new Date().toISOString(),
          recipientName: body.recipientName
        })
      });
    } catch (err) {
      console.log('Documents module notification failed (non-critical):', err);
    }

    // Notify client via Messaging module (WhatsApp/SMS)
    try {
      await fetch(`${process.env.NEXT_PUBLIC_API_URL}/api/messaging/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: order.client,
          template: 'order_delivered',
          variables: {
            orderNumber: order.orderNumber,
            deliveredAt: new Date().toLocaleString(),
            recipientName: body.recipientName || 'your representative'
          }
        })
      });
    } catch (err) {
      console.log('Client notification failed (non-critical):', err);
    }

    // Populate for response
    const populatedOrder = await Order.findById(order._id)
      .populate('client', 'name phone email')
      .populate('assignedTo', 'firstName lastName phone')
      .populate('items.product', 'sku name');

    return successResponse({
      order: populatedOrder,
      message: 'Order marked as delivered successfully',
      deliverySummary: {
        deliveredAt: order.actualDeliveryDate,
        recipient: body.recipientName,
        itemsDelivered: order.items.length,
        totalValue: order.total
      },
      nextSteps: [
        'Record payment if cash on delivery',
        'Complete order when payment settled',
        'Handle any delivery disputes within 24 hours'
      ]
    });

  } catch (error: any) {
    console.error('Error marking order as delivered:', error);
    return errorResponse(error.message || 'Failed to mark as delivered', 500);
  }
}
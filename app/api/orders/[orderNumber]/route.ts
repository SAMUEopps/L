// app/api/orders/[orderNumber]/route.ts

/**
 * SINGLE ORDER API
 * 
 * GET    /api/orders/:orderNumber - Get order details
 * PATCH  /api/orders/:orderNumber - Update order (DRAFT only)
 * DELETE /api/orders/:orderNumber - Delete order (DRAFT only)
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Order } from '@/lib/models/Order';
import { Product } from '@/lib/models/PriceList';
import { Client } from '@/lib/models/Client';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

// ============================================================================
// GET /api/orders/:orderNumber - Get single order details
// ============================================================================

/**
 * @route   GET /api/orders/:orderNumber
 * @desc    Get detailed order information
 * @access  Authenticated staff
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     order: IOrder,
 *     canEdit: boolean,
 *     canCancel: boolean,
 *     canConfirm: boolean,
 *     nextActions: string[]
 *   }
 * }
 */
export async function GET(
  request: NextRequest,
  { params }: { params: { orderNumber: string } }
) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const order = await Order.findOne({ orderNumber: params.orderNumber })
      .populate('client', 'name phone email category deliveryPoints')
      .populate('createdBy', 'firstName lastName email')
      .populate('assignedTo', 'firstName lastName email phone')
      .populate('approvedBy', 'firstName lastName')
      .populate('items.product', 'sku name description photos stockQuantity')
      .populate('messages.from', 'firstName lastName')
      .populate('generatedDocuments.documentId', 'documentNumber type status total')
      .lean();

    if (!order) {
      return errorResponse('Order not found', 404);
    }

    // Determine available actions based on status and role
    const userRole = session.user.role;
    const userId = session.user.id;
    const nextActions: string[] = [];

    if (order.status === 'DRAFT') {
      nextActions.push('edit', 'confirm', 'cancel');
    } else if (order.status === 'CONFIRMED') {
      nextActions.push('start_packing');
      if (order.total >= 100000 && !order.approvedBy && ['manager', 'admin'].includes(userRole)) {
        nextActions.push('approve');
      }
    } else if (order.status === 'PACKING') {
      nextActions.push('verify_items', 'mark_packed');
    } else if (order.status === 'PACKED') {
      nextActions.push('deliver');
    } else if (order.status === 'DELIVERED') {
      nextActions.push('complete', 'add_payment');
    }

    return successResponse({
      order,
      canEdit: order.status === 'DRAFT',
      canCancel: ['DRAFT', 'CONFIRMED', 'PACKING'].includes(order.status),
      canConfirm: order.status === 'DRAFT' && (order.createdBy.toString() === userId || ['manager', 'admin'].includes(userRole)),
      nextActions,
      verificationProgress: {
        verified: order.items.filter((i: any) => i.verified?.scanned).length,
        total: order.items.length,
        percentage: order.items.length > 0 
          ? Math.round((order.items.filter((i: any) => i.verified?.scanned).length / order.items.length) * 100)
          : 0
      }
    });

  } catch (error: any) {
    console.error('Error fetching order:', error);
    return errorResponse(error.message || 'Failed to fetch order', 500);
  }
}

// ============================================================================
// PATCH /api/orders/:orderNumber - Update order (DRAFT only)
// ============================================================================

/**
 * @route   PATCH /api/orders/:orderNumber
 * @desc    Update order details (only when status is DRAFT)
 * @access  Creator, Admin, Manager
 * 
 * @body    {
 *            items?: [...], // Full replacement of items
 *            destination?: {...},
 *            requestedDeliveryDate?: string,
 *            deposit?: number,
 *            notes?: string (adds message)
 *          }
 * 
 * @errors  409 - Order is locked (not DRAFT status)
 */
export async function PATCH(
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

    // Critical check: Only DRAFT orders can be edited
    if (order.status !== 'DRAFT') {
      return errorResponse(
        `Order is locked and cannot be modified (current status: ${order.status}). Only DRAFT orders can be edited.`,
        409
      );
    }

    // Authorization: Creator, admin, or manager
    const userId = session.user.id;
    const isAuthorized = 
      order.createdBy.toString() === userId || 
      ['admin', 'manager'].includes(session.user.role);

    if (!isAuthorized) {
      return errorResponse('Not authorized to edit this order', 403);
    }

    const body = await request.json();
    const updates: any = {};
    let recalculate = false;

    // Update items if provided
    if (body.items) {
      if (!Array.isArray(body.items) || body.items.length === 0) {
        return errorResponse('Items array cannot be empty', 400);
      }

      // Re-fetch products and create new snapshots
      const newItems = [];
      let newSubtotal = 0;
      const client = await Client.findById(order.client);

      for (const item of body.items) {
        const product = await Product.findById(item.product);
        if (!product) {
          return errorResponse(`Product not found: ${item.product}`, 404);
        }

        // Check stock
        if (product.stockQuantity < item.quantity) {
          return errorResponse(
            `Insufficient stock for ${product.sku}. Available: ${product.stockQuantity}`,
            400
          );
        }

        const unitPrice = product.getPriceForTier(item.priceTier || client?.category || 'retail');
        const total = Math.round(unitPrice * item.quantity * 100) / 100;

        newItems.push({
          product: product._id,
          sku: product.sku,
          name: product.name,
          description: product.description,
          category: product.category,
          quantity: item.quantity,
          unitPrice,
          total,
          verified: { scanned: false },
          reservedQuantity: 0
        });

        newSubtotal += total;
      }

      updates.items = newItems;
      updates.subtotal = newSubtotal;
      recalculate = true;
    }

    // Update destination
    if (body.destination) {
      updates.destination = {
        deliveryPointId: body.destination.deliveryPointId || order.destination.deliveryPointId,
        name: body.destination.name || order.destination.name,
        address: body.destination.address || order.destination.address,
        contactPhone: body.destination.contactPhone || order.destination.contactPhone,
        instructions: body.destination.instructions || order.destination.instructions
      };
    }

    // Update delivery date
    if (body.requestedDeliveryDate) {
      const newDate = new Date(body.requestedDeliveryDate);
      if (newDate < order.orderDate) {
        return errorResponse('Delivery date cannot be before order date', 400);
      }
      updates.requestedDeliveryDate = newDate;
    }

    // Update deposit
    if (body.deposit !== undefined) {
      updates.deposit = body.deposit;
      recalculate = true;
    }

    // Recalculate financials if needed
    if (recalculate) {
      const subtotal = updates.subtotal || order.subtotal;
      const taxRate = order.taxRate;
      const tax = Math.round(subtotal * (taxRate / 100) * 100) / 100;
      const total = subtotal + tax;
      const deposit = updates.deposit !== undefined ? updates.deposit : order.deposit;
      const balance = total - deposit - order.payments.reduce((sum: number, p: any) => sum + p.amount, 0);

      updates.tax = tax;
      updates.total = total;
      updates.balance = balance;
    }

    // Add note as message if provided
    if (body.notes) {
      updates.$push = {
        messages: {
          from: new Types.ObjectId(userId),
          fromModel: 'Staff',
          text: `Order updated: ${body.notes}`,
          isInternal: true,
          messageType: 'status_update',
          timestamp: new Date()
        }
      };
    }

    // Increment version
    updates.version = order.version + 1;

    // Apply updates
    const updatedOrder = await Order.findOneAndUpdate(
      { orderNumber: params.orderNumber },
      updates,
      { new: true, runValidators: true }
    )
      .populate('client', 'name phone category')
      .populate('createdBy', 'firstName lastName')
      .populate('items.product', 'sku name photos');

    // Log activity
    console.log(`[Activity] ORDER_UPDATED: ${params.orderNumber} by ${userId}`);

    return successResponse({
      order: updatedOrder,
      message: 'Order updated successfully',
      version: updates.version
    });

  } catch (error: any) {
    console.error('Error updating order:', error);
    return errorResponse(error.message || 'Failed to update order', 500);
  }
}

// ============================================================================
// DELETE /api/orders/:orderNumber - Delete order (DRAFT only)
// ============================================================================

/**
 * @route   DELETE /api/orders/:orderNumber
 * @desc    Delete order (hard delete only if no documents generated)
 * @access  Creator or Admin
 * 
 * @errors  409 - Order is confirmed or beyond (cannot delete)
 *        400 - Order has generated documents (must cancel instead)
 */
export async function DELETE(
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

    // Can only delete DRAFT orders
    if (order.status !== 'DRAFT') {
      return errorResponse(
        `Cannot delete order with status: ${order.status}. Use cancel endpoint instead.`,
        409
      );
    }

    // Authorization
    const isAuthorized = 
      order.createdBy.toString() === session.user.id || 
      session.user.role === 'admin';

    if (!isAuthorized) {
      return errorResponse('Not authorized to delete this order', 403);
    }

    // Check if any documents were generated
    if (order.generatedDocuments && order.generatedDocuments.length > 0) {
      return errorResponse(
        'Order has associated documents. Cancel instead of delete.',
        400
      );
    }

    await Order.deleteOne({ orderNumber: params.orderNumber });

    // Log activity
    console.log(`[Activity] ORDER_DELETED: ${params.orderNumber} by ${session.user.id}`);

    return successResponse({
      message: 'Order deleted successfully'
    });

  } catch (error: any) {
    console.error('Error deleting order:', error);
    return errorResponse(error.message || 'Failed to delete order', 500);
  }
}
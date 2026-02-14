// app/api/orders/[orderNumber]/items/route.ts

/**
 * ORDER ITEMS API
 * 
 * POST   /api/orders/:orderNumber/items - Add item to order
 * DELETE /api/orders/:orderNumber/items?itemId=xxx - Remove item
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Order } from '@/lib/models/Order';
import { Product } from '@/lib/models/PriceList';
import { Client } from '@/lib/models/Client';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

// ============================================================================
// POST /api/orders/:orderNumber/items - Add item to order
// ============================================================================

/**
 * @route   POST /api/orders/:orderNumber/items
 * @desc    Add new item to DRAFT order with price snapshot
 * @access  Sales (creator), Admin, Manager
 * 
 * @body    {
 *            product: string (ObjectId),
 *            quantity: number,
 *            priceTier?: 'retail' | 'wholesale' | 'special'
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     order: IOrder,
 *     addedItem: {
 *       sku: string,
 *       name: string,
 *       quantity: number,
 *       unitPrice: number,
 *       total: number
 *     }
 *   }
 * }
 * 
 * @errors  400 - Invalid input, insufficient stock
 *         403 - Not authorized
 *         404 - Order or product not found
 *         409 - Order not in DRAFT status
 */
export async function POST(
  request: NextRequest,
  { params }: { params: { orderNumber: string } }
) {
  try {
    await dbConnect();

    // Authentication
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    // Find order
    const order = await Order.findOne({ orderNumber: params.orderNumber });
    if (!order) {
      return errorResponse('Order not found', 404);
    }

    // CRITICAL: Only DRAFT orders can be modified
    if (order.status !== 'DRAFT') {
      return errorResponse(
        `Cannot add items: Order is ${order.status}. Only DRAFT orders can be modified.`,
        409
      );
    }

    // Authorization: Creator, admin, or manager
    const userId = session.user.id;
    const userRole = session.user.role;
    const isCreator = order.createdBy.toString() === userId;
    
    if (!isCreator && !['admin', 'manager'].includes(userRole)) {
      return errorResponse('Not authorized to modify this order', 403);
    }

    const body = await request.json();

    // Validate required fields
    if (!body.product || !body.quantity) {
      return errorResponse('Product ID and quantity are required', 400);
    }

    if (body.quantity < 1 || !Number.isInteger(body.quantity)) {
      return errorResponse('Quantity must be a positive whole number', 400);
    }

    // Fetch product with current pricing
    const product = await Product.findById(body.product);
    if (!product) {
      return errorResponse(`Product not found: ${body.product}`, 404);
    }

    // Check stock availability
    if (product.stockQuantity < body.quantity) {
      return errorResponse(
        `Insufficient stock for ${product.sku}. Available: ${product.stockQuantity}, Requested: ${body.quantity}`,
        400,
        { 
          sku: product.sku,
          available: product.stockQuantity,
          requested: body.quantity
        }
      );
    }

    // Get client for pricing tier
    const client = await Client.findById(order.client);
    const priceTier = body.priceTier || client?.category || 'retail';
    
    // Get price from product's tier pricing
    const unitPrice = product.getPriceForTier(priceTier);
    const total = Math.round(unitPrice * body.quantity * 100) / 100;

    // Create item with immutable snapshot data
    const newItem = {
      product: product._id,
      sku: product.sku,
      name: product.name,
      description: product.description,
      category: product.category,
      quantity: body.quantity,
      unitPrice: unitPrice,
      total: total,
      verified: {
        scanned: false
      },
      reservedQuantity: 0
    };

    // Add to order items array
    order.items.push(newItem as any);

    // Recalculate order totals
    order.subtotal = order.items.reduce((sum, item) => sum + item.total, 0);
    order.tax = Math.round(order.subtotal * (order.taxRate / 100) * 100) / 100;
    order.total = order.subtotal + order.tax;
    
    // Recalculate balance (preserve existing payments)
    const totalPaid = order.payments.reduce((sum, p) => sum + p.amount, 0) + order.deposit;
    order.balance = Math.max(0, order.total - totalPaid);

    // Increment version for audit trail
    order.version += 1;

    // Add system message
    order.messages.push({
      from: new Types.ObjectId(userId),
      fromModel: 'Staff',
      text: `Added item: ${product.name} (${product.sku}) x${body.quantity} @ ${unitPrice}`,
      isInternal: true,
      messageType: 'status_update',
      timestamp: new Date()
    } as any);

    await order.save();

    // Populate for response
    const populatedOrder = await Order.findById(order._id)
      .populate('client', 'name phone category')
      .populate('createdBy', 'firstName lastName')
      .populate('items.product', 'sku name photos');

    return successResponse({
      order: populatedOrder,
      addedItem: {
        sku: product.sku,
        name: product.name,
        quantity: body.quantity,
        unitPrice: unitPrice,
        total: total,
        priceTier: priceTier
      },
      orderTotals: {
        subtotal: order.subtotal,
        tax: order.tax,
        total: order.total,
        balance: order.balance
      },
      message: `Item ${product.sku} added successfully`
    });

  } catch (error: any) {
    console.error('Error adding item to order:', error);
    return errorResponse(error.message || 'Failed to add item', 500);
  }
}

// ============================================================================
// DELETE /api/orders/:orderNumber/items?itemId=xxx - Remove item from order
// ============================================================================

/**
 * @route   DELETE /api/orders/:orderNumber/items?itemId=xxx
 * @desc    Remove item from DRAFT order
 * @access  Sales (creator), Admin, Manager
 * 
 * @query   itemId: string (required) - The _id of the item to remove
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     removedItem: { sku, name, quantity },
 *     order: IOrder
 *   }
 * }
 * 
 * @errors  400 - Missing itemId
 *         403 - Not authorized
 *         404 - Order or item not found
 *         409 - Order not in DRAFT status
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

    // Get itemId from query string
    const { searchParams } = new URL(request.url);
    const itemId = searchParams.get('itemId');

    if (!itemId) {
      return errorResponse('Query parameter "itemId" is required', 400);
    }

    // Find order
    const order = await Order.findOne({ orderNumber: params.orderNumber });
    if (!order) {
      return errorResponse('Order not found', 404);
    }

    // CRITICAL: Only DRAFT orders can be modified
    if (order.status !== 'DRAFT') {
      return errorResponse(
        `Cannot remove items: Order is ${order.status}. Only DRAFT orders can be modified.`,
        409
      );
    }

    // Authorization
    const userId = session.user.id;
    const userRole = session.user.role;
    const isCreator = order.createdBy.toString() === userId;
    
    if (!isCreator && !['admin', 'manager'].includes(userRole)) {
      return errorResponse('Not authorized to modify this order', 403);
    }

    // Find item index
    const itemIndex = order.items.findIndex(
      (item: any) => item._id.toString() === itemId
    );

    if (itemIndex === -1) {
      return errorResponse('Item not found in this order', 404);
    }

    // Get item details before removal for response
    const removedItem = order.items[itemIndex];

    // Cannot remove if already reserved (shouldn't happen in DRAFT, but safety check)
    if (removedItem.reservedQuantity > 0) {
      return errorResponse(
        'Cannot remove item: Stock already reserved. Cancel and recreate order.',
        409
      );
    }

    // Remove item from array
    order.items.splice(itemIndex, 1);

    // Recalculate totals
    if (order.items.length === 0) {
      // Empty order
      order.subtotal = 0;
      order.tax = 0;
      order.total = 0;
      order.balance = 0;
    } else {
      order.subtotal = order.items.reduce((sum, item) => sum + item.total, 0);
      order.tax = Math.round(order.subtotal * (order.taxRate / 100) * 100) / 100;
      order.total = order.subtotal + order.tax;
      
      const totalPaid = order.payments.reduce((sum, p) => sum + p.amount, 0) + order.deposit;
      order.balance = Math.max(0, order.total - totalPaid);
    }

    // Increment version
    order.version += 1;

    // Add system message
    order.messages.push({
      from: new Types.ObjectId(userId),
      fromModel: 'Staff',
      text: `Removed item: ${removedItem.name} (${removedItem.sku})`,
      isInternal: true,
      messageType: 'status_update',
      timestamp: new Date()
    } as any);

    await order.save();

    // Populate for response
    const populatedOrder = await Order.findById(order._id)
      .populate('client', 'name phone')
      .populate('items.product', 'sku name');

    return successResponse({
      removedItem: {
        itemId: itemId,
        sku: removedItem.sku,
        name: removedItem.name,
        quantity: removedItem.quantity,
        unitPrice: removedItem.unitPrice,
        total: removedItem.total
      },
      order: populatedOrder,
      orderTotals: {
        subtotal: order.subtotal,
        tax: order.tax,
        total: order.total,
        balance: order.balance,
        itemCount: order.items.length
      },
      message: `Item ${removedItem.sku} removed successfully`
    });

  } catch (error: any) {
    console.error('Error removing item from order:', error);
    return errorResponse(error.message || 'Failed to remove item', 500);
  }
}
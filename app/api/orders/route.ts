// app/api/orders/route.ts

/**
 * ORDERS API - Main Endpoint
 * 
 * GET  /api/orders - List orders with filtering
 * POST /api/orders - Create new order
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
// GET /api/orders - List orders with role-based filtering
// ============================================================================

/**
 * @route   GET /api/orders
 * @desc    Get orders list with filters
 * @access  Authenticated staff
 * 
 * @query   {
 *            status?: 'DRAFT' | 'CONFIRMED' | 'PACKING' | 'PACKED' | 'DELIVERED' | 'COMPLETED' | 'CANCELLED',
 *            client?: string (ObjectId),
 *            assignedTo?: string (ObjectId),
 *            from?: string (ISO date),
 *            to?: string (ISO date),
 *            requiresApproval?: 'true' | 'false',
 *            priority?: 'URGENT' | 'NORMAL',
 *            page?: number (default: 1),
 *            limit?: number (default: 20),
 *            sortBy?: string (default: 'orderDate'),
 *            sortOrder?: 'asc' | 'desc' (default: 'desc')
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     orders: IOrder[],
 *     pagination: {
 *       page: number,
 *       limit: number,
 *       total: number,
 *       pages: number
 *     }
 *   }
 * }
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    // Authentication
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { searchParams } = new URL(request.url);
    
    // Build query based on role and filters
    const query: any = {};
    
    // Role-based filtering
    const userRole = session.user.role;
    const userId = session.user.id;
    
    switch (userRole) {
      case 'sales': // Jacky - sees own created orders, DRAFT/CONFIRMED
        query.$or = [
          { createdBy: userId, status: { $in: ['DRAFT', 'CONFIRMED'] } },
          { assignedTo: userId, status: { $nin: ['DRAFT', 'CANCELLED', 'COMPLETED'] } }
        ];
        break;
      case 'manager': // Gilbert - sees all needing approval, all CONFIRMED+
        if (searchParams.get('requiresApproval') === 'true') {
          query.total = { $gte: 100000 };
          query.approvedBy = { $exists: false };
        }
        break;
      case 'finance': // George - sees cash sales, payment-related
        query.$or = [
          { status: { $in: ['DELIVERED', 'COMPLETED'] } },
          { balance: { $gt: 0 } }
        ];
        break;
      case 'delivery':
        query.status = { $in: ['PACKED', 'DELIVERED'] };
        query.assignedTo = userId;
        break;
      case 'packaging':
        query.status = { $in: ['CONFIRMED', 'PACKING', 'PACKED'] };
        break;
      // Admin sees all (no additional filters)
    }

    // Apply query filters
    if (searchParams.get('status')) {
      query.status = searchParams.get('status');
    }
    if (searchParams.get('client')) {
      query.client = new Types.ObjectId(searchParams.get('client')!);
    }
    if (searchParams.get('assignedTo')) {
      query.assignedTo = new Types.ObjectId(searchParams.get('assignedTo')!);
    }

    // Date range
    const dateQuery: any = {};
    if (searchParams.get('from')) {
      dateQuery.$gte = new Date(searchParams.get('from')!);
    }
    if (searchParams.get('to')) {
      dateQuery.$lte = new Date(searchParams.get('to')!);
    }
    if (Object.keys(dateQuery).length > 0) {
      query.orderDate = dateQuery;
    }

    // Pagination
    const page = parseInt(searchParams.get('page') || '1');
    const limit = Math.min(parseInt(searchParams.get('limit') || '20'), 100);
    const skip = (page - 1) * limit;

    // Sorting
    const sortBy = searchParams.get('sortBy') || 'orderDate';
    const sortOrder = searchParams.get('sortOrder') === 'asc' ? 1 : -1;
    const sort: any = {};
    sort[sortBy] = sortOrder;

    // Execute query
    const [orders, total] = await Promise.all([
      Order.find(query)
        .populate('client', 'name phone category')
        .populate('createdBy', 'firstName lastName')
        .populate('assignedTo', 'firstName lastName')
        .populate('items.product', 'sku name photos')
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .lean(),
      Order.countDocuments(query)
    ]);

    // Add computed fields
    const formattedOrders = orders.map(order => ({
      ...order,
      canEdit: order.status === 'DRAFT',
      isLocked: order.status !== 'DRAFT',
      requiresApproval: order.total >= 100000 && !order.approvedBy,
      verificationProgress: {
        verified: order.items.filter((i: any) => i.verified?.scanned).length,
        total: order.items.length,
        percentage: order.items.length > 0 
          ? Math.round((order.items.filter((i: any) => i.verified?.scanned).length / order.items.length) * 100)
          : 0
      }
    }));

    return successResponse({
      orders: formattedOrders,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });

  } catch (error: any) {
    console.error('Error fetching orders:', error);
    return errorResponse(error.message || 'Failed to fetch orders', 500);
  }
}

// ============================================================================
// POST /api/orders - Create new order
// ============================================================================

/**
 * @route   POST /api/orders
 * @desc    Create new order in DRAFT status
 * @access  Sales, Admin
 * 
 * @body    {
 *            client: string (ObjectId),
 *            destination: {
 *              deliveryPointId: string,
 *              name: string,
 *              address: string,
 *              contactPhone?: string,
 *              instructions?: string
 *            },
 *            items: [{
 *              product: string (ObjectId),
 *              quantity: number,
 *              priceTier: 'retail' | 'wholesale' | 'special'
 *            }],
 *            requestedDeliveryDate: string (ISO date),
 *            notes?: string,
 *            deposit?: number
 *          }
 * 
 * @response 201 {
 *   success: true,
 *   data: IOrder
 * }
 * 
 * @errors  400 - Invalid input, insufficient stock
 *         401 - Unauthorized
 *         403 - Forbidden (role not allowed)
 *         404 - Client or product not found
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    // Authentication & Authorization
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const allowedRoles = ['sales', 'admin', 'manager'];
    if (!allowedRoles.includes(session.user.role)) {
      return errorResponse('Only sales staff can create orders', 403);
    }

    const body = await request.json();

    // Validate client
    const client = await Client.findById(body.client);
    if (!client) {
      return errorResponse('Client not found', 404);
    }

    // Check if client is on hold
    if (client.accountStatus === 'on_hold') {
      return errorResponse('Client account is on hold', 403);
    }

    // Validate destination
    if (!body.destination?.deliveryPointId || !body.destination?.address) {
      return errorResponse('Destination delivery point and address are required', 400);
    }

    // Validate items
    if (!Array.isArray(body.items) || body.items.length === 0) {
      return errorResponse('At least one item is required', 400);
    }

    // Process items - fetch products and create snapshots
    const orderItems = [];
    let subtotal = 0;

    for (const item of body.items) {
      const product = await Product.findById(item.product);
      if (!product) {
        return errorResponse(`Product not found: ${item.product}`, 404);
      }

      // Check stock availability (soft check for DRAFT)
      if (product.stockQuantity < item.quantity) {
        return errorResponse(
          `Insufficient stock for ${product.sku}. Available: ${product.stockQuantity}, Requested: ${item.quantity}`,
          400
        );
      }

      // Get price from tier
      const unitPrice = product.getPriceForTier(item.priceTier || client.category || 'retail');
      const total = Math.round(unitPrice * item.quantity * 100) / 100;

      orderItems.push({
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

      subtotal += total;
    }

    // Calculate financials
    const taxRate = 16; // Configurable
    const tax = Math.round(subtotal * (taxRate / 100) * 100) / 100;
    const total = subtotal + tax;
    const deposit = body.deposit || 0;
    const balance = total - deposit;

    // Check credit limit if applicable
    if (client.creditLimit && balance > client.availableCredit) {
      return errorResponse(
        `Exceeds client credit limit. Available: ${client.availableCredit}, Required: ${balance}`,
        400
      );
    }

    // Generate order number
    const orderNumber = await Order.generateOrderNumber();

    // Create order
    const order = new Order({
      orderNumber,
      client: client._id,
      destination: {
        deliveryPointId: body.destination.deliveryPointId,
        name: body.destination.name,
        address: body.destination.address,
        contactPhone: body.destination.contactPhone,
        instructions: body.destination.instructions
      },
      items: orderItems,
      subtotal,
      taxRate,
      tax,
      total,
      deposit,
      balance,
      requestedDeliveryDate: new Date(body.requestedDeliveryDate),
      createdBy: new Types.ObjectId(session.user.id),
      status: 'DRAFT',
      statusHistory: [{
        status: 'DRAFT',
        changedBy: new Types.ObjectId(session.user.id),
        reason: 'Order created'
      }],
      messages: body.notes ? [{
        from: new Types.ObjectId(session.user.id),
        fromModel: 'Staff',
        text: body.notes,
        isInternal: true,
        messageType: 'text',
        timestamp: new Date()
      }] : []
    });

    await order.save();

    // Populate for response
    const populatedOrder = await Order.findById(order._id)
      .populate('client', 'name phone category')
      .populate('createdBy', 'firstName lastName')
      .populate('items.product', 'sku name photos');

    // Log activity (Time Management integration point)
    console.log(`[Activity] ORDER_CREATED: ${orderNumber} by ${session.user.id}`);

    return successResponse({
      order: populatedOrder,
      requiresApproval: total >= 100000,
      canEdit: true,
      message: 'Order created successfully'
    }, 201);

  } catch (error: any) {
    console.error('Error creating order:', error);
    return errorResponse(error.message || 'Failed to create order', 500);
  }
}
// app/api/orders/by-client/[clientId]/route.ts

/**
 * CLIENT ORDERS API
 * 
 * GET /api/orders/by-client/:clientId
 * Returns all orders for a specific client
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Order } from '@/lib/models/Order';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   GET /api/orders/by-client/:clientId
 * @desc    Get all orders for a specific client
 * @access  Authenticated staff (client's own orders visible to all staff)
 * 
 * @query   {
 *            status?: string,
 *            from?: string (ISO date),
 *            to?: string (ISO date),
 *            page?: number,
 *            limit?: number
 *          }
 */
export async function GET(
  request: NextRequest,
  { params }: { params: { clientId: string } }
) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    // Validate clientId
    if (!Types.ObjectId.isValid(params.clientId)) {
      return errorResponse('Invalid client ID', 400);
    }

    const { searchParams } = new URL(request.url);
    
    const query: any = {
      client: new Types.ObjectId(params.clientId)
    };

    if (searchParams.get('status')) {
      query.status = searchParams.get('status');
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

    const page = parseInt(searchParams.get('page') || '1');
    const limit = parseInt(searchParams.get('limit') || '20');

    const [orders, total] = await Promise.all([
      Order.find(query)
        .populate('createdBy', 'firstName lastName')
        .populate('assignedTo', 'firstName lastName')
        .sort({ orderDate: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Order.countDocuments(query)
    ]);

    // Calculate client statistics
    const stats = {
      totalOrders: total,
      totalSpent: orders.reduce((sum: number, o: any) => sum + (o.status !== 'CANCELLED' ? o.total : 0), 0),
      completedOrders: orders.filter((o: any) => o.status === 'COMPLETED').length,
      cancelledOrders: orders.filter((o: any) => o.status === 'CANCELLED').length,
      averageOrderValue: orders.length > 0 
        ? orders.reduce((sum: number, o: any) => sum + o.total, 0) / orders.length 
        : 0
    };

    return successResponse({
      orders,
      stats,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });

  } catch (error: any) {
    console.error('Error fetching client orders:', error);
    return errorResponse(error.message || 'Failed to fetch orders', 500);
  }
}
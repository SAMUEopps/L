// app/api/orders/pending-approval/route.ts

/**
 * PENDING APPROVAL API
 * 
 * GET /api/orders/pending-approval
 * Returns orders requiring manager approval (high-value)
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Order } from '@/lib/models/Order';
import { successResponse, errorResponse } from '@/lib/utils/api-response';

/**
 * @route   GET /api/orders/pending-approval
 * @desc    Get orders requiring manager approval
 * @access  Manager, Admin, Finance
 * 
 * @query   {
 *            page?: number,
 *            limit?: number,
 *            minValue?: number (default: 100000)
 *          }
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const allowedRoles = ['manager', 'admin', 'finance'];
    if (!allowedRoles.includes(session.user.role)) {
      return errorResponse('Not authorized to view approval queue', 403);
    }

    const { searchParams } = new URL(request.url);
    const minValue = parseInt(searchParams.get('minValue') || '100000');
    const page = parseInt(searchParams.get('page') || '1');
    const limit = parseInt(searchParams.get('limit') || '20');

    const query = {
      total: { $gte: minValue },
      approvedBy: { $exists: false },
      status: { $nin: ['CANCELLED', 'COMPLETED'] }
    };

    const [orders, total] = await Promise.all([
      Order.find(query)
        .populate('client', 'name phone category creditLimit')
        .populate('createdBy', 'firstName lastName')
        .sort({ total: -1, createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Order.countDocuments(query)
    ]);

    // Add urgency indicators
    const formattedOrders = orders.map(order => ({
      ...order,
      urgency: order.total > 500000 ? 'HIGH' : order.total > 200000 ? 'MEDIUM' : 'NORMAL',
      daysPending: Math.floor((Date.now() - new Date(order.createdAt).getTime()) / (1000 * 60 * 60 * 24))
    }));

    return successResponse({
      orders: formattedOrders,
      summary: {
        totalPending: total,
        highValueCount: orders.filter((o: any) => o.total > 500000).length,
        totalValue: orders.reduce((sum: number, o: any) => sum + o.total, 0)
      },
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });

  } catch (error: any) {
    console.error('Error fetching pending approvals:', error);
    return errorResponse(error.message || 'Failed to fetch approvals', 500);
  }
}
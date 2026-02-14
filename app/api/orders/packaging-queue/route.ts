// app/api/orders/packaging-queue/route.ts

/**
 * PACKAGING QUEUE API
 * 
 * GET /api/orders/packaging-queue
 * Returns orders ready for packaging (CONFIRMED status)
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Order } from '@/lib/models/Order';
import { successResponse, errorResponse } from '@/lib/utils/api-response';

/**
 * @route   GET /api/orders/packaging-queue
 * @desc    Get orders ready for packaging workflow
 * @access  Packaging staff, Admin, Manager
 * 
 * @query   {
 *            status?: 'CONFIRMED' | 'PACKING' | 'PACKED',
 *            priority?: 'URGENT' | 'NORMAL',
 *            page?: number,
 *            limit?: number
 *          }
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const allowedRoles = ['packaging', 'admin', 'manager'];
    if (!allowedRoles.includes(session.user.role)) {
      return errorResponse('Not authorized to view packaging queue', 403);
    }

    const { searchParams } = new URL(request.url);
    const status = searchParams.get('status') || 'CONFIRMED';
    const page = parseInt(searchParams.get('page') || '1');
    const limit = parseInt(searchSearchParams.get('limit') || '20');

    const query: any = {
      status: { $in: ['CONFIRMED', 'PACKING', 'PACKED'] }
    };

    if (['CONFIRMED', 'PACKING', 'PACKED'].includes(status)) {
      query.status = status;
    }

    const [orders, total] = await Promise.all([
      Order.find(query)
        .populate('client', 'name phone')
        .populate('createdBy', 'firstName lastName')
        .populate('assignedTo', 'firstName lastName')
        .populate('items.product', 'sku name photos stockQuantity')
        .sort({ 
          requestedDeliveryDate: 1,  // Urgent deliveries first
          createdAt: 1 
        })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Order.countDocuments(query)
    ]);

    // Calculate priority based on delivery date
    const now = new Date();
    const formattedOrders = orders.map(order => {
      const deliveryDate = new Date(order.requestedDeliveryDate);
      const hoursUntilDelivery = (deliveryDate.getTime() - now.getTime()) / (1000 * 60 * 60);
      
      let priority = 'NORMAL';
      if (hoursUntilDelivery < 24) priority = 'URGENT';
      else if (hoursUntilDelivery < 72) priority = 'HIGH';

      return {
        ...order,
        priority,
        hoursUntilDelivery: Math.round(hoursUntilDelivery),
        verificationProgress: {
          verified: order.items.filter((i: any) => i.verified?.scanned).length,
          total: order.items.length,
          percentage: Math.round((order.items.filter((i: any) => i.verified?.scanned).length / order.items.length) * 100)
        }
      };
    });

    // Sort by priority
    formattedOrders.sort((a, b) => {
      const priorityOrder = { URGENT: 0, HIGH: 1, NORMAL: 2 };
      return priorityOrder[a.priority as keyof typeof priorityOrder] - priorityOrder[b.priority as keyof typeof priorityOrder];
    });

    return successResponse({
      orders: formattedOrders,
      summary: {
        total,
        confirmed: orders.filter((o: any) => o.status === 'CONFIRMED').length,
        packing: orders.filter((o: any) => o.status === 'PACKING').length,
        packed: orders.filter((o: any) => o.status === 'PACKED').length,
        urgent: formattedOrders.filter((o: any) => o.priority === 'URGENT').length
      },
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });

  } catch (error: any) {
    console.error('Error fetching packaging queue:', error);
    return errorResponse(error.message || 'Failed to fetch queue', 500);
  }
}
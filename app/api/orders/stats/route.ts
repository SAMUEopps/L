// app/api/orders/stats/route.ts

/**
 * ORDERS STATS API
 * 
 * GET /api/orders/stats
 * Dashboard statistics for orders module
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Order } from '@/lib/models/Order';
import { successResponse, errorResponse } from '@/lib/utils/api-response';

/**
 * @route   GET /api/orders/stats
 * @desc    Get order statistics and KPIs
 * @access  Admin, Manager, Dashboard
 * 
 * @query   {
 *            period?: 'today' | 'week' | 'month' | 'year' (default: 'month'),
 *            startDate?: string,
 *            endDate?: string
 *          }
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { searchParams } = new URL(request.url);
    const period = searchParams.get('period') || 'month';

    // Calculate date range
    const now = new Date();
    let startDate: Date;
    let endDate: Date = new Date(now.setHours(23, 59, 59, 999));

    switch (period) {
      case 'today':
        startDate = new Date();
        startDate.setHours(0, 0, 0, 0);
        break;
      case 'week':
        startDate = new Date();
        startDate.setDate(startDate.getDate() - 7);
        break;
      case 'year':
        startDate = new Date(now.getFullYear(), 0, 1);
        break;
      case 'month':
      default:
        startDate = new Date(now.getFullYear(), now.getMonth(), 1);
    }

    // Custom date override
    if (searchParams.get('startDate')) {
      startDate = new Date(searchParams.get('startDate')!);
    }
    if (searchParams.get('endDate')) {
      endDate = new Date(searchParams.get('endDate')!);
      endDate.setHours(23, 59, 59, 999);
    }

    // Run aggregations in parallel
    const [
      statusCounts,
      financialSummary,
      dailyTrend,
      topClients,
      statusBreakdown
    ] = await Promise.all([
      // Count by status
      Order.aggregate([
        { $match: { createdAt: { $gte: startDate, $lte: endDate } } },
        { $group: { _id: '$status', count: { $sum: 1 } } }
      ]),

      // Financial summary
      Order.aggregate([
        { 
          $match: { 
            createdAt: { $gte: startDate, $lte: endDate },
            status: { $nin: ['CANCELLED'] }
          } 
        },
        {
          $group: {
            _id: null,
            totalOrders: { $sum: 1 },
            totalValue: { $sum: '$total' },
            totalPaid: { $sum: { $subtract: ['$total', '$balance'] } },
            totalOutstanding: { $sum: '$balance' },
            averageOrderValue: { $avg: '$total' }
          }
        }
      ]),

      // Daily trend
      Order.aggregate([
        {
          $match: {
            createdAt: { $gte: startDate, $lte: endDate },
            status: { $nin: ['CANCELLED'] }
          }
        },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
            orders: { $sum: 1 },
            revenue: { $sum: '$total' }
          }
        },
        { $sort: { _id: 1 } }
      ]),

      // Top clients
      Order.aggregate([
        {
          $match: {
            createdAt: { $gte: startDate, $lte: endDate },
            status: { $nin: ['CANCELLED'] }
          }
        },
        {
          $group: {
            _id: '$client',
            orderCount: { $sum: 1 },
            totalValue: { $sum: '$total' }
          }
        },
        { $sort: { totalValue: -1 } },
        { $limit: 5 }
      ]),

      // Status breakdown with values
      Order.aggregate([
        { $match: { createdAt: { $gte: startDate, $lte: endDate } } },
        {
          $group: {
            _id: '$status',
            count: { $sum: 1 },
            value: { $sum: '$total' }
          }
        }
      ])
    ]);

    // Format status counts
    const statusMap: Record<string, number> = {};
    statusCounts.forEach((s: any) => statusMap[s._id] = s.count);

    // Calculate conversion rates
    const totalCreated = statusMap['DRAFT'] || 0 + statusMap['CONFIRMED'] || 0 + statusMap['PACKING'] || 0 + 
                        statusMap['PACKED'] || 0 + statusMap['DELIVERED'] || 0 + statusMap['COMPLETED'] || 0;
    const completed = statusMap['COMPLETED'] || 0;
    const conversionRate = totalCreated > 0 ? Math.round((completed / totalCreated) * 100) : 0;

    // Pipeline health
    const pipelineStats = {
      draft: statusMap['DRAFT'] || 0,
      confirmed: statusMap['CONFIRMED'] || 0,
      packing: statusMap['PACKING'] || 0,
      packed: statusMap['PACKED'] || 0,
      delivered: statusMap['DELIVERED'] || 0,
      completed: statusMap['COMPLETED'] || 0,
      cancelled: statusMap['CANCELLED'] || 0
    };

    return successResponse({
      period: {
        start: startDate,
        end: endDate,
        label: period
      },
      summary: {
        totalOrders: financialSummary[0]?.totalOrders || 0,
        totalValue: Math.round(financialSummary[0]?.totalValue || 0),
        totalPaid: Math.round(financialSummary[0]?.totalPaid || 0),
        totalOutstanding: Math.round(financialSummary[0]?.totalOutstanding || 0),
        averageOrderValue: Math.round(financialSummary[0]?.averageOrderValue || 0),
        conversionRate
      },
      pipeline: pipelineStats,
      trends: {
        daily: dailyTrend.map((d: any) => ({
          date: d._id,
          orders: d.orders,
          revenue: Math.round(d.revenue)
        }))
      },
      topClients: topClients.map((c: any) => ({
        clientId: c._id,
        orderCount: c.orderCount,
        totalValue: Math.round(c.totalValue)
      })),
      statusBreakdown: statusBreakdown.map((s: any) => ({
        status: s._id,
        count: s.count,
        value: Math.round(s.value)
      }))
    });

  } catch (error: any) {
    console.error('Error fetching order stats:', error);
    return errorResponse(error.message || 'Failed to fetch statistics', 500);
  }
}
// app/api/clients/analytics/top/route.ts

/**
 * TOP CLIENTS ANALYTICS API
 * 
 * GET /api/clients/analytics/top
 * Revenue leaders and top performers
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Client } from '@/lib/models/Client';

const successResponse = (data: any) => 
  NextResponse.json({ success: true, data });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   GET /api/clients/analytics/top
 * @desc    Get top clients by revenue
 * @access  Admin, Manager
 * 
 * Query Parameters:
 * - period: month | quarter | year (default: quarter)
 * - limit: number (default: 10, max: 50)
 * - category: Filter by client category
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    if (!['admin', 'manager'].includes(session.user.role)) {
      return errorResponse('Insufficient permissions', 403);
    }

    const { searchParams } = new URL(request.url);
    const period = searchParams.get('period') || 'quarter';
    const limit = Math.min(parseInt(searchParams.get('limit') || '10'), 50);
    const category = searchParams.get('category');

    const now = new Date();
    let startDate: Date;

    switch (period) {
      case 'month':
        startDate = new Date(now.getFullYear(), now.getMonth(), 1);
        break;
      case 'quarter':
        const quarter = Math.floor(now.getMonth() / 3);
        startDate = new Date(now.getFullYear(), quarter * 3, 1);
        break;
      case 'year':
        startDate = new Date(now.getFullYear(), 0, 1);
        break;
      default:
        startDate = new Date(now.getFullYear(), 0, 1);
    }

    // Build match stage
    const matchStage: any = {
      'stats.firstOrderDate': { $lte: now },
      'account.totalPurchases': { $gt: 0 }
    };

    if (category) matchStage.category = category;

    // Aggregate top clients
    const topClients = await Client.aggregate([
      { $match: matchStage },
      {
        $project: {
          clientNumber: 1,
          name: 1,
          category: 1,
          totalPurchases: '$account.totalPurchases',
          totalPaid: '$account.totalPaid',
          totalOrders: '$stats.totalOrders',
          averageOrderValue: '$stats.averageOrderValue',
          lastOrderDate: '$stats.lastOrderDate',
          trend: '$stats.trend'
        }
      },
      { $sort: { totalPurchases: -1 } },
      { $limit: limit }
    ]);

    // Calculate growth (simplified - compare to previous period)
    const previousPeriodStart = new Date(startDate);
    previousPeriodStart.setMonth(previousPeriodStart.getMonth() - 
      (period === 'month' ? 1 : period === 'quarter' ? 3 : 12)
    );

    const formattedClients = topClients.map((client, index) => ({
      rank: index + 1,
      client: {
        _id: client._id,
        clientNumber: client.clientNumber,
        name: client.name,
        category: client.category
      },
      revenue: client.totalPurchases,
      totalPaid: client.totalPaid,
      balanceDue: client.totalPurchases - client.totalPaid,
      orderCount: client.totalOrders,
      averageOrderValue: client.averageOrderValue,
      lastOrderDate: client.lastOrderDate,
      trend: client.trend,
      growth: 'N/A' // Would calculate from historical data
    }));

    // Calculate totals
    const totals = formattedClients.reduce((acc, c) => ({
      totalRevenue: acc.totalRevenue + c.revenue,
      totalOrders: acc.totalOrders + c.orderCount,
      totalBalance: acc.totalBalance + c.balanceDue
    }), { totalRevenue: 0, totalOrders: 0, totalBalance: 0 });

    return successResponse({
      period: `${period.toUpperCase()} ${period === 'month' ? now.toLocaleString('default', { month: 'long' }) : now.getFullYear()}`,
      generatedAt: new Date(),
      clients: formattedClients,
      summary: {
        totalClients: formattedClients.length,
        ...totals,
        averageOrderValue: totals.totalOrders > 0 ? 
          Math.round(totals.totalRevenue / totals.totalOrders) : 0
      }
    });

  } catch (error: any) {
    console.error('Error fetching top clients:', error);
    return errorResponse(error.message || 'Failed to fetch analytics', 500);
  }
}
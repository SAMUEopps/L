// app/api/documents/stats/route.ts

/**
 * DOCUMENTS STATS API
 * 
 * GET /api/documents/stats - Get document statistics and KPIs
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { FinancialDocument } from '@/lib/models/FinancialDocument';
import { authenticateRequest, hasPermission } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';

/**
 * @route   GET /api/documents/stats
 * @desc    Get document statistics for dashboard
 * @access  Admin, Manager, Finance
 * 
 * @query   {
 *            period?: 'today' | 'week' | 'month' | 'year' (default: 'month'),
 *            startDate?: string,
 *            endDate?: string
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     period: { start: Date, end: Date },
 *     summary: {
 *       totalDocuments: number,
 *       totalValue: number,
 *       totalPaid: number,
 *       totalOutstanding: number
 *     },
 *     byType: {
 *       INVOICE: { count: number, value: number, paid: number, outstanding: number },
 *       QUOTATION: { count: number, value: number, accepted: number, rejected: number },
 *       CASH_SALE: { count: number, value: number }
 *     },
 *     byStatus: {
 *       DRAFT: number,
 *       ISSUED: number,
 *       PAID: number,
 *       PARTIAL: number,
 *       OVERDUE: number,
 *       CANCELLED: number
 *     },
 *     trends: {
 *       daily: [...],
 *       weekly: [...]
 *     },
 *     topClients: [...],
 *     performance: {
 *       averagePaymentTime: number, // days
 *       collectionRate: number, // percentage
 *       voidRate: number
 *     }
 *   }
 * }
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    if (!hasPermission(auth, 'REPORT', 'READ') && !hasPermission(auth, 'DASHBOARD', 'READ')) {
      return errors.forbidden();
    }

    const { searchParams } = new URL(request.url);
    const period = searchParams.get('period') || 'month';
    
    // Calculate date range
    const now = new Date();
    let startDate: Date;
    let endDate: Date = new Date(now.setHours(23, 59, 59, 999));

    switch (period) {
      case 'today':
        startDate = new Date(now.setHours(0, 0, 0, 0));
        break;
      case 'week':
        startDate = new Date(now);
        startDate.setDate(startDate.getDate() - 7);
        break;
      case 'year':
        startDate = new Date(now.getFullYear(), 0, 1);
        break;
      case 'month':
      default:
        startDate = new Date(now.getFullYear(), now.getMonth(), 1);
    }

    // Custom date range override
    if (searchParams.get('startDate')) {
      startDate = new Date(searchParams.get('startDate')!);
    }
    if (searchParams.get('endDate')) {
      endDate = new Date(searchParams.get('endDate')!);
      endDate.setHours(23, 59, 59, 999);
    }

    // Get statistics
    const stats = await FinancialDocument.aggregate([
      {
        $match: {
          createdAt: { $gte: startDate, $lte: endDate },
          'voidInfo.isVoided': false
        }
      },
      {
        $group: {
          _id: null,
          totalDocuments: { $sum: 1 },
          totalValue: { $sum: '$total' },
          totalPaid: { $sum: '$amountPaid' },
          totalOutstanding: { $sum: '$balanceDue' }
        }
      }
    ]);

    // By type breakdown
    const byType = await FinancialDocument.aggregate([
      {
        $match: {
          createdAt: { $gte: startDate, $lte: endDate },
          'voidInfo.isVoided': false
        }
      },
      {
        $group: {
          _id: '$documentType',
          count: { $sum: 1 },
          value: { $sum: '$total' },
          paid: { $sum: '$amountPaid' },
          outstanding: { $sum: '$balanceDue' }
        }
      }
    ]);

    // By status
    const byStatus = await FinancialDocument.aggregate([
      {
        $match: {
          createdAt: { $gte: startDate, $lte: endDate }
        }
      },
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 }
        }
      }
    ]);

    // Daily trend
    const dailyTrend = await FinancialDocument.aggregate([
      {
        $match: {
          createdAt: { $gte: startDate, $lte: endDate },
          'voidInfo.isVoided': false
        }
      },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
          count: { $sum: 1 },
          value: { $sum: '$total' }
        }
      },
      { $sort: { _id: 1 } }
    ]);

    // Top clients
    const topClients = await FinancialDocument.aggregate([
      {
        $match: {
          createdAt: { $gte: startDate, $lte: endDate },
          'voidInfo.isVoided': false
        }
      },
      {
        $group: {
          _id: '$client.clientId',
          name: { $first: '$client.name' },
          documentCount: { $sum: 1 },
          totalValue: { $sum: '$total' }
        }
      },
      { $sort: { totalValue: -1 } },
      { $limit: 5 }
    ]);

    // Performance metrics
    const paidInvoices = await FinancialDocument.find({
      documentType: 'INVOICE',
      status: 'PAID',
      createdAt: { $gte: startDate, $lte: endDate },
      'voidInfo.isVoided': false
    }).select('createdAt issueDate lastPaymentDate');

    let avgPaymentTime = 0;
    if (paidInvoices.length > 0) {
      const totalDays = paidInvoices.reduce((sum, inv) => {
        const created = inv.createdAt.getTime();
        const paid = (inv.lastPaymentDate || new Date()).getTime();
        const days = Math.round((paid - created) / (1000 * 60 * 60 * 24));
        return sum + days;
      }, 0);
      avgPaymentTime = Math.round(totalDays / paidInvoices.length);
    }

    // Collection rate (paid + partial) / total issued
    const collectionStats = await FinancialDocument.aggregate([
      {
        $match: {
          documentType: 'INVOICE',
          createdAt: { $gte: startDate, $lte: endDate },
          'voidInfo.isVoided': false,
          status: { $in: ['PAID', 'PARTIAL', 'ISSUED', 'OVERDUE'] }
        }
      },
      {
        $group: {
          _id: null,
          total: { $sum: '$total' },
          paid: { $sum: '$amountPaid' }
        }
      }
    ]);

    const collectionRate = collectionStats.length > 0 && collectionStats[0].total > 0
      ? Math.round((collectionStats[0].paid / collectionStats[0].total) * 100)
      : 0;

    // Void rate
    const voidStats = await FinancialDocument.aggregate([
      {
        $match: {
          createdAt: { $gte: startDate, $lte: endDate }
        }
      },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          voided: {
            $sum: { $cond: [{ $eq: ['$voidInfo.isVoided', true] }, 1, 0] }
          }
        }
      }
    ]);

    const voidRate = voidStats.length > 0 && voidStats[0].total > 0
      ? Math.round((voidStats[0].voided / voidStats[0].total) * 100)
      : 0;

    // Format byType into object structure
    const byTypeFormatted: Record<string, any> = {};
    byType.forEach((item: any) => {
      byTypeFormatted[item._id] = {
        count: item.count,
        value: item.value,
        paid: item.paid || 0,
        outstanding: item.outstanding || 0
      };
    });

    // Format byStatus into object structure
    const byStatusFormatted: Record<string, number> = {};
    byStatus.forEach((item: any) => {
      byStatusFormatted[item._id] = item.count;
    });

    // Ensure all status types are present
    const allStatuses = ['DRAFT', 'ISSUED', 'PAID', 'PARTIAL', 'OVERDUE', 'CANCELLED'];
    allStatuses.forEach(status => {
      if (!byStatusFormatted[status]) {
        byStatusFormatted[status] = 0;
      }
    });

    return successResponse({
      period: {
        start: startDate,
        end: endDate
      },
      summary: {
        totalDocuments: stats[0]?.totalDocuments || 0,
        totalValue: stats[0]?.totalValue || 0,
        totalPaid: stats[0]?.totalPaid || 0,
        totalOutstanding: stats[0]?.totalOutstanding || 0
      },
      byType: byTypeFormatted,
      byStatus: byStatusFormatted,
      trends: {
        daily: dailyTrend.map((item: any) => ({
          date: item._id,
          count: item.count,
          value: item.value
        }))
      },
      topClients: topClients.map((client: any) => ({
        clientId: client._id,
        name: client.name,
        documentCount: client.documentCount,
        totalValue: client.totalValue
      })),
      performance: {
        averagePaymentTime: avgPaymentTime,
        collectionRate,
        voidRate
      }
    });

  } catch (error) {
    console.error('Error fetching document stats:', error);
    return errors.internalServerError('Failed to fetch document statistics');
  }
}
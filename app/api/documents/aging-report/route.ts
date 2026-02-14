// app/api/documents/aging-report/route.ts

/**
 * AGING REPORT API
 * 
 * GET /api/documents/aging-report - Get accounts receivable aging
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { FinancialDocument } from '@/lib/models/FinancialDocument';
import { authenticateRequest, hasPermission } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   GET /api/documents/aging-report
 * @desc    Get aging report for outstanding invoices
 * @access  George (Finance), Admin
 * 
 * @query   {
 *            asOfDate?: string (ISO date, default: today),
 *            clientId?: string,        // Filter by specific client
 *            minAmount?: number,       // Only invoices above this amount
 *            includeDetails?: boolean  // Include individual invoices
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     asOfDate: Date,
 *     summary: {
 *       totalReceivables: number,
 *       totalInvoices: number,
 *       atRiskAmount: number
 *     },
 *     buckets: [
 *       {
 *         range: 'Current' | '1-30 Days' | '31-60 Days' | '61-90 Days' | '90+ Days',
 *         amount: number,
 *         count: number,
 *         percentage: number,
 *         invoices?: [...]  // If includeDetails=true
 *       }
 *     ],
 *     byClient: [
 *       {
 *         clientId: string,
 *         clientName: string,
 *         totalDue: number,
 *         oldestInvoice: Date,
 *         bucketBreakdown: {...}
 *       }
 *     ]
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

    if (!hasPermission(auth, 'REPORT', 'READ')) {
      return errors.forbidden();
    }

    const { searchParams } = new URL(request.url);
    const asOfDate = searchParams.get('asOfDate') 
      ? new Date(searchParams.get('asOfDate')!)
      : new Date();
    const clientId = searchParams.get('clientId');
    const minAmount = parseFloat(searchParams.get('minAmount') || '0');
    const includeDetails = searchParams.get('includeDetails') === 'true';

    // Build match criteria
    const match: any = {
      documentType: 'INVOICE',
      status: { $in: ['ISSUED', 'PARTIAL', 'OVERDUE'] },
      'voidInfo.isVoided': false,
      balanceDue: { $gt: minAmount }
    };

    if (clientId) {
      match['client.clientId'] = new Types.ObjectId(clientId);
    }

    // Get aging data
    const agingData = await FinancialDocument.aggregate([
      { $match: match },
      {
        $addFields: {
          daysOverdue: {
            $max: [
              0,
              {
                $ceil: {
                  $divide: [
                    { $subtract: [asOfDate, '$dueDate'] },
                    1000 * 60 * 60 * 24
                  ]
                }
              }
            ]
          }
        }
      },
      {
        $bucket: {
          groupBy: '$daysOverdue',
          boundaries: [0, 1, 31, 61, 91, 9999],
          default: 'Invalid',
          output: {
            total: { $sum: '$balanceDue' },
            count: { $sum: 1 },
            invoices: includeDetails 
              ? { $push: '$$ROOT' }
              : { $push: { documentNumber: '$documentNumber', balanceDue: '$balanceDue', daysOverdue: '$daysOverdue' } }
          }
        }
      }
    ]);

    // Format buckets
    const bucketNames = ['Current', '1-30 Days', '31-60 Days', '61-90 Days', '90+ Days'];
    const buckets = agingData.map((bucket: any, index: number) => ({
      range: bucketNames[index] || 'Unknown',
      amount: bucket.total,
      count: bucket.count,
      percentage: 0, // Will calculate after we have total
      invoices: includeDetails ? bucket.invoices : undefined
    }));

    // Calculate total for percentages
    const totalReceivables = buckets.reduce((sum: number, b: any) => sum + b.amount, 0);
    buckets.forEach((b: any) => {
      b.percentage = totalReceivables > 0 ? Math.round((b.amount / totalReceivables) * 1000) / 10 : 0;
    });

    // Get client breakdown
    const clientBreakdown = await FinancialDocument.aggregate([
      { $match: match },
      {
        $addFields: {
          daysOverdue: {
            $max: [
              0,
              {
                $ceil: {
                  $divide: [
                    { $subtract: [asOfDate, '$dueDate'] },
                    1000 * 60 * 60 * 24
                  ]
                }
              }
            ]
          }
        }
      },
      {
        $group: {
          _id: '$client.clientId',
          clientName: { $first: '$client.name' },
          totalDue: { $sum: '$balanceDue' },
          invoiceCount: { $sum: 1 },
          oldestInvoice: { $min: '$dueDate' },
          current: {
            $sum: { $cond: [{ $lt: ['$daysOverdue', 1] }, '$balanceDue', 0] }
          },
          days1to30: {
            $sum: { $cond: [{ $and: [{ $gte: ['$daysOverdue', 1] }, { $lt: ['$daysOverdue', 31] }] }, '$balanceDue', 0] }
          },
          days31to60: {
            $sum: { $cond: [{ $and: [{ $gte: ['$daysOverdue', 31] }, { $lt: ['$daysOverdue', 61] }] }, '$balanceDue', 0] }
          },
          days61to90: {
            $sum: { $cond: [{ $and: [{ $gte: ['$daysOverdue', 61] }, { $lt: ['$daysOverdue', 91] }] }, '$balanceDue', 0] }
          },
          days90plus: {
            $sum: { $cond: [{ $gte: ['$daysOverdue', 91] }, '$balanceDue', 0] }
          }
        }
      },
      { $sort: { totalDue: -1 } }
    ]);

    const atRiskAmount = buckets
      .filter((b: any) => ['61-90 Days', '90+ Days'].includes(b.range))
      .reduce((sum: number, b: any) => sum + b.amount, 0);

    return successResponse({
      asOfDate,
      summary: {
        totalReceivables,
        totalInvoices: buckets.reduce((sum: number, b: any) => sum + b.count, 0),
        atRiskAmount,
        atRiskPercentage: totalReceivables > 0 ? Math.round((atRiskAmount / totalReceivables) * 1000) / 10 : 0
      },
      buckets,
      byClient: clientBreakdown.map((c: any) => ({
        clientId: c._id,
        clientName: c.clientName,
        totalDue: c.totalDue,
        invoiceCount: c.invoiceCount,
        oldestInvoice: c.oldestInvoice,
        daysOverdue: Math.max(0, Math.ceil((asOfDate.getTime() - new Date(c.oldestInvoice).getTime()) / (1000 * 60 * 60 * 24))),
        bucketBreakdown: {
          current: c.current,
          '1-30': c.days1to30,
          '31-60': c.days31to60,
          '61-90': c.days61to90,
          '90+': c.days90plus
        }
      }))
    });

  } catch (error) {
    console.error('Aging report error:', error);
    return errors.serverError();
  }
}
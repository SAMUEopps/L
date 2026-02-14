// app/api/clients/analytics/attention/route.ts

/**
 * CLIENTS REQUIRING ATTENTION API
 * 
 * GET /api/clients/analytics/attention
 * Dashboard alerts for at-risk clients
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
 * @route   GET /api/clients/analytics/attention
 * @desc    Get clients requiring immediate attention
 * @access  Admin, Manager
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

    const now = new Date();
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const ninetyDaysAgo = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);

    // Run multiple queries in parallel
    const [
      overdueBalances,
      onHoldAccounts,
      creditSuspended,
      inactiveClients,
      highMaintenance,
      approachingCreditLimit
    ] = await Promise.all([
      // Overdue balances (> 30 days)
      Client.find({
        'account.balanceDue': { $gt: 0 },
        'account.oldestUnpaidInvoice': { $lt: thirtyDaysAgo }
      }).select('clientNumber name account assignedTo').populate('assignedTo', 'firstName lastName').lean(),

      // On-hold accounts
      Client.find({ 'flags.onHold': true })
        .select('clientNumber name flags internalNotes assignedTo')
        .populate('assignedTo', 'firstName lastName').lean(),

      // Credit suspended with balance
      Client.find({
        'flags.creditSuspended': true,
        'account.balanceDue': { $gt: 0 }
      }).select('clientNumber name account flags').lean(),

      // Inactive clients (> 90 days)
      Client.find({
        'stats.lastOrderDate': { $lt: ninetyDaysAgo },
        'stats.totalOrders': { $gt: 0 }
      }).select('clientNumber name stats category').lean(),

      // High maintenance
      Client.find({ 'flags.highMaintenance': true })
        .select('clientNumber name flags communications').lean(),

      // Approaching credit limit (80%+ utilized)
      Client.find({
        $expr: {
          $gte: [
            { $divide: ['$account.balanceDue', '$account.creditLimit'] },
            0.8
          ]
        },
        'account.creditLimit': { $gt: 0 }
      }).select('clientNumber name account').lean()
    ]);

    // Format alerts
    const alerts = [
      ...overdueBalances.map(c => ({
        type: 'OVERDUE_BALANCE',
        priority: 'HIGH',
        client: { _id: c._id, clientNumber: c.clientNumber, name: c.name },
        details: {
          balanceDue: c.account.balanceDue,
          daysOverdue: Math.floor((now.getTime() - new Date(c.account.oldestUnpaidInvoice).getTime()) / (1000 * 60 * 60 * 24))
        },
        assignedTo: c.assignedTo ? `${(c.assignedTo as any).firstName} ${(c.assignedTo as any).lastName}` : 'Unassigned',
        actionRequired: 'Follow up for payment'
      })),

      ...onHoldAccounts.map(c => ({
        type: 'ACCOUNT_ON_HOLD',
        priority: 'HIGH',
        client: { _id: c._id, clientNumber: c.clientNumber, name: c.name },
        details: { reason: c.internalNotes?.substring(0, 100) },
        assignedTo: c.assignedTo ? `${(c.assignedTo as any).firstName} ${(c.assignedTo as any).lastName}` : 'Unassigned',
        actionRequired: 'Review hold status'
      })),

      ...creditSuspended.map(c => ({
        type: 'CREDIT_SUSPENDED',
        priority: 'HIGH',
        client: { _id: c._id, clientNumber: c.clientNumber, name: c.name },
        details: { balanceDue: c.account.balanceDue },
        actionRequired: 'Require payment before new orders'
      })),

      ...inactiveClients.map(c => ({
        type: 'INACTIVE_CLIENT',
        priority: 'MEDIUM',
        client: { _id: c._id, clientNumber: c.clientNumber, name: c.name },
        details: {
          daysSinceLastOrder: Math.floor((now.getTime() - new Date(c.stats.lastOrderDate).getTime()) / (1000 * 60 * 60 * 24)),
          totalHistoricalOrders: c.stats.totalOrders
        },
        actionRequired: 'Re-engagement campaign'
      })),

      ...highMaintenance.map(c => ({
        type: 'HIGH_MAINTENANCE',
        priority: 'MEDIUM',
        client: { _id: c._id, clientNumber: c.clientNumber, name: c.name },
        details: {
          recentCommunications: (c.communications || []).filter((comm: any) => 
            new Date(comm.timestamp) > thirtyDaysAgo
          ).length
        },
        actionRequired: 'Review service level agreement'
      })),

      ...approachingCreditLimit.map(c => ({
        type: 'CREDIT_LIMIT_WARNING',
        priority: 'MEDIUM',
        client: { _id: c._id, clientNumber: c.clientNumber, name: c.name },
        details: {
          creditLimit: c.account.creditLimit,
          balanceDue: c.account.balanceDue,
          utilization: Math.round((c.account.balanceDue / c.account.creditLimit) * 100)
        },
        actionRequired: 'Monitor or request partial payment'
      }))
    ];

    // Sort by priority
    const priorityOrder = { HIGH: 0, MEDIUM: 1, LOW: 2 };
    alerts.sort((a, b) => priorityOrder[a.priority] - priorityOrder[b.priority]);

    return successResponse({
      generatedAt: new Date(),
      summary: {
        totalAlerts: alerts.length,
        highPriority: alerts.filter(a => a.priority === 'HIGH').length,
        mediumPriority: alerts.filter(a => a.priority === 'MEDIUM').length,
        byType: alerts.reduce((acc, a) => {
          acc[a.type] = (acc[a.type] || 0) + 1;
          return acc;
        }, {} as Record<string, number>)
      },
      alerts
    });

  } catch (error: any) {
    console.error('Error fetching attention list:', error);
    return errorResponse(error.message || 'Failed to fetch alerts', 500);
  }
}
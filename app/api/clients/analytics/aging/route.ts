// app/api/clients/analytics/aging/route.ts

/**
 * AGING RECEIVABLES API
 * 
 * GET /api/clients/analytics/aging
 * Outstanding balances by age buckets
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
 * @route   GET /api/clients/analytics/aging
 * @desc    Get aging receivables report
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

    // Find all clients with balance due
    const clients = await Client.find({ 
      'account.balanceDue': { $gt: 0 } 
    })
    .select('clientNumber name category account addresses flags assignedTo')
    .populate('assignedTo', 'firstName lastName')
    .lean();

    // Calculate aging buckets (simplified - would use actual invoice dates)
    const aging = clients.map(client => {
      const balanceDue = client.account.balanceDue;
      const oldestUnpaid = client.account.oldestUnpaidInvoice;
      
      let daysCurrent = 0;
      let days30 = 0;
      let days60 = 0;
      let days90 = 0;

      if (!oldestUnpaid) {
        // No specific date, assume current
        daysCurrent = balanceDue;
      } else {
        const days = Math.floor((now.getTime() - new Date(oldestUnpaid).getTime()) / (1000 * 60 * 60 * 24));
        
        if (days <= 30) {
          daysCurrent = balanceDue;
        } else if (days <= 60) {
          days30 = balanceDue;
        } else if (days <= 90) {
          days60 = balanceDue;
        } else {
          days90 = balanceDue;
        }
      }

      // Determine risk level
      let risk = 'LOW';
      if (days90 > 0 || client.flags.creditSuspended) risk = 'HIGH';
      else if (days60 > 0 || client.flags.isSlowPayer) risk = 'MEDIUM';

      return {
        client: {
          _id: client._id,
          clientNumber: client.clientNumber,
          name: client.name,
          category: client.category,
          assignedTo: client.assignedTo ? 
            `${(client.assignedTo as any).firstName} ${(client.assignedTo as any).lastName}` : 
            'Unassigned'
        },
        aging: {
          current: daysCurrent,
          days30,
          days60,
          days90,
          total: balanceDue
        },
        risk,
        flags: client.flags,
        lastPaymentDate: client.account.lastPaymentDate,
        daysSinceLastPayment: client.account.lastPaymentDate ?
          Math.floor((now.getTime() - new Date(client.account.lastPaymentDate).getTime()) / (1000 * 60 * 60 * 24)) :
          null
      };
    });

    // Sort by risk then by total
    aging.sort((a, b) => {
      const riskOrder = { HIGH: 0, MEDIUM: 1, LOW: 2 };
      if (riskOrder[a.risk] !== riskOrder[b.risk]) {
        return riskOrder[a.risk] - riskOrder[b.risk];
      }
      return b.aging.total - a.aging.total;
    });

    // Calculate totals
    const totals = aging.reduce((acc, c) => ({
      current: acc.current + c.aging.current,
      days30: acc.days30 + c.aging.days30,
      days60: acc.days60 + c.aging.days60,
      days90: acc.days90 + c.aging.days90,
      total: acc.total + c.aging.total
    }), { current: 0, days30: 0, days60: 0, days90: 0, total: 0 });

    return successResponse({
      generatedAt: new Date(),
      summary: {
        totalClients: aging.length,
        totalOutstanding: totals.total,
        aging: totals,
        riskDistribution: {
          high: aging.filter(c => c.risk === 'HIGH').length,
          medium: aging.filter(c => c.risk === 'MEDIUM').length,
          low: aging.filter(c => c.risk === 'LOW').length
        }
      },
      clients: aging
    });

  } catch (error: any) {
    console.error('Error generating aging report:', error);
    return errorResponse(error.message || 'Failed to generate report', 500);
  }
}
// app/api/clients/[id]/summary/route.ts

/**
 * CLIENT SUMMARY API (Lightweight)
 * 
 * GET /api/clients/[id]/summary
 * Quick client card for order creation, lookups
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Client } from '@/lib/models/Client';
import { Types } from 'mongoose';

const successResponse = (data: any) => 
  NextResponse.json({ success: true, data });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

interface RouteParams {
  params: { id: string };
}

/**
 * @route   GET /api/clients/[id]/summary
 * @desc    Get lightweight client summary for quick lookups
 * @access  Any authenticated staff
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { id } = params;

    if (!Types.ObjectId.isValid(id)) {
      return errorResponse('Invalid client ID', 400);
    }

    const client = await Client.findById(id)
      .select('clientNumber name category phones emails addresses account flags stats lastActivityAt assignedTo')
      .populate('assignedTo', 'firstName lastName')
      .lean();

    if (!client) {
      return errorResponse('Client not found', 404);
    }

    // Build lightweight summary
    const summary = {
      clientId: client._id,
      clientNumber: client.clientNumber,
      name: client.name,
      category: client.category,
      
      financial: {
        balanceDue: client.account?.balanceDue || 0,
        availableCredit: client.account?.availableCredit || 0,
        creditWorthy: isCreditWorthy(client),
        paymentTerms: client.paymentTerms || 0
      },
      
      activity: {
        totalOrders: client.stats?.totalOrders || 0,
        lastOrderDate: client.stats?.lastOrderDate,
        daysSinceLastOrder: client.stats?.daysSinceLastOrder,
        trend: client.stats?.trend || 'INACTIVE'
      },
      
      flags: {
        isSlowPayer: client.flags?.isSlowPayer || false,
        requiresDeposit: client.flags?.requiresDeposit || false,
        onHold: client.flags?.onHold || false,
        creditSuspended: client.flags?.creditSuspended || false
      },
      
      statusColor: getStatusColor(client),
      primaryPhone: client.phones?.find((p: any) => p.isPrimary)?.number || client.phones?.[0]?.number,
      primaryEmail: client.emails?.[0],
      
      defaultAddress: client.addresses?.find((a: any) => a.isDefault && a.active) || 
                     client.addresses?.find((a: any) => a.active),
      
      assignedTo: client.assignedTo ? {
        _id: (client.assignedTo as any)._id,
        name: `${(client.assignedTo as any).firstName} ${(client.assignedTo as any).lastName}`
      } : null,
      
      lastActivityAt: client.lastActivityAt
    };

    return successResponse(summary);

  } catch (error: any) {
    console.error('Error fetching client summary:', error);
    return errorResponse(error.message || 'Failed to fetch summary', 500);
  }
}

function isCreditWorthy(client: any): boolean {
  const flags = client.flags || {};
  const account = client.account || {};
  
  return !flags.creditSuspended && 
         !flags.onHold && 
         (account.availableCredit || 0) > 0 &&
         (account.onTimePaymentRate || 100) >= 80;
}

function getStatusColor(client: any): string {
  const flags = client.flags || {};
  const stats = client.stats || {};
  
  if (flags.preferred) return 'gold';
  if (flags.onHold) return 'red';
  if (flags.isSlowPayer) return 'orange';
  if (stats.trend === 'GROWING') return 'green';
  if (stats.trend === 'DECLINING') return 'yellow';
  return 'gray';
}
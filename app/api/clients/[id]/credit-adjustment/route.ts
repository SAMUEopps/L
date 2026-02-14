// app/api/clients/[id]/credit-adjustment/route.ts

/**
 * CLIENT CREDIT ADJUSTMENT API
 * 
 * POST /api/clients/[id]/credit-adjustment
 * Modify credit limit with approval workflow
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
 * @route   POST /api/clients/[id]/credit-adjustment
 * @desc    Adjust client credit limit
 * @access  Admin, Manager
 * 
 * Request Body:
 * {
 *   "newLimit": 750000,
 *   "reason": "Increased order volume, good payment history",
 *   "temporary": false,
 *   "expiryDate": null,
 *   "requiresReview": true
 * }
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    // Only admin and manager can adjust credit
    if (!['admin', 'manager'].includes(session.user.role)) {
      return errorResponse('Insufficient permissions', 403);
    }

    const { id } = params;
    const body = await request.json();

    if (!Types.ObjectId.isValid(id)) {
      return errorResponse('Invalid client ID', 400);
    }

    if (!body.newLimit || body.newLimit < 0) {
      return errorResponse('Valid credit limit required', 400);
    }

    if (!body.reason || body.reason.length < 10) {
      return errorResponse('Detailed reason required (min 10 characters)', 400);
    }

    const client = await Client.findById(id);
    if (!client) {
      return errorResponse('Client not found', 404);
    }

    const oldLimit = client.account.creditLimit;
    const newLimit = body.newLimit;

    // Calculate new available credit
    const balanceDue = client.account.balanceDue;
    const newAvailable = newLimit - Math.max(0, balanceDue);

    // Update credit limit
    client.account.creditLimit = newLimit;
    client.account.availableCredit = newAvailable;
    
    // If increasing limit significantly, clear suspension if balance OK
    if (newLimit > oldLimit && balanceDue <= 0 && client.flags.creditSuspended) {
      client.flags.creditSuspended = false;
    }

    await client.save();

    // Log the adjustment
    await client.logCommunication(
      'EMAIL',
      'OUTBOUND',
      `Credit limit adjusted from KSh ${oldLimit.toLocaleString()} to KSh ${newLimit.toLocaleString()}`,
      new Types.ObjectId(session.user.id),
      {
        relatedTo: 'GENERAL',
        outcome: body.reason,
        details: `Approved by: ${session.user.name}${body.temporary ? '. Temporary until: ' + body.expiryDate : ''}`
      }
    );

    // Create notification for significant changes
    const changePercent = ((newLimit - oldLimit) / oldLimit) * 100;
    if (Math.abs(changePercent) > 50) {
      console.log(`[CREDIT ALERT] Significant credit change for ${client.name}: ${changePercent > 0 ? '+' : ''}${changePercent.toFixed(0)}%`);
    }

    return successResponse({
      message: 'Credit limit adjusted successfully',
      adjustment: {
        previousLimit: oldLimit,
        newLimit: newLimit,
        change: newLimit - oldLimit,
        changePercent: Math.round(changePercent * 100) / 100,
        balanceDue: balanceDue,
        newAvailableCredit: newAvailable,
        reason: body.reason,
        approvedBy: session.user.id,
        approvedByName: session.user.name,
        temporary: body.temporary || false,
        expiryDate: body.expiryDate
      },
      flags: {
        creditSuspended: client.flags.creditSuspended,
        requiresDeposit: client.flags.requiresDeposit
      },
      canPlaceOrder: client.canPlaceOrder(10000)
    });

  } catch (error: any) {
    console.error('Error adjusting credit:', error);
    return errorResponse(error.message || 'Failed to adjust credit limit', 500);
  }
}
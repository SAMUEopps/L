// app/api/clients/[id]/flags/route.ts

/**
 * CLIENT FLAGS MANAGEMENT API
 * 
 * PATCH /api/clients/[id]/flags
 * Update risk flags and behavioral markers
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
 * @route   PATCH /api/clients/[id]/flags
 * @desc    Update client risk flags and behavioral markers
 * @access  Admin, Manager
 * 
 * Request Body:
 * {
 *   "isSlowPayer": true,
 *   "requiresDeposit": true,
 *   "onHold": false,
 *   "reason": "Multiple late payments (45+ days)",
 *   "reviewDate": "2024-04-01",
 *   "autoTriggers": true  // Auto-enable related flags
 * }
 */
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    // Only admin and manager can modify flags
    if (!['admin', 'manager'].includes(session.user.role)) {
      return errorResponse('Insufficient permissions', 403);
    }

    const { id } = params;
    const body = await request.json();

    if (!Types.ObjectId.isValid(id)) {
      return errorResponse('Invalid client ID', 400);
    }

    const client = await Client.findById(id);
    if (!client) {
      return errorResponse('Client not found', 404);
    }

    const flagUpdates: any = {};
    const auditLog: string[] = [];
    const autoTriggers: string[] = [];

    // Process each flag
    const flagFields = [
      'isSlowPayer', 'isFrequentDisputer', 'frequentChanger',
      'highMaintenance', 'preferred', 'onHold', 'requiresDeposit',
      'creditSuspended', 'specialHandling', 'autoApprove'
    ];

    for (const flag of flagFields) {
      if (body[flag] !== undefined) {
        const oldValue = client.flags[flag];
        const newValue = body[flag];
        
        if (oldValue !== newValue) {
          flagUpdates[`flags.${flag}`] = newValue;
          auditLog.push(`${flag}: ${oldValue} → ${newValue}`);
          
          // Auto-triggers
          if (body.autoTriggers !== false) {
            if (flag === 'isSlowPayer' && newValue === true && !client.flags.requiresDeposit) {
              flagUpdates['flags.requiresDeposit'] = true;
              autoTriggers.push('requiresDeposit auto-enabled (slow payer)');
            }
            
            if (flag === 'onHold' && newValue === true) {
              flagUpdates['flags.autoApprove'] = false;
              autoTriggers.push('autoApprove disabled (account on hold)');
            }
            
            if (flag === 'preferred' && newValue === true) {
              flagUpdates['flags.autoApprove'] = true;
              autoTriggers.push('autoApprove enabled (preferred client)');
            }
          }
        }
      }
    }

    // Apply updates if any
    if (Object.keys(flagUpdates).length > 0) {
      await Client.updateOne({ _id: id }, { $set: flagUpdates });
      
      // Log the flag change
      await client.logCommunication(
        'EMAIL',
        'OUTBOUND',
        `Risk flags updated: ${auditLog.join(', ')}${autoTriggers.length > 0 ? '. Auto-triggers: ' + autoTriggers.join(', ') : ''}`,
        new Types.ObjectId(session.user.id),
        {
          relatedTo: 'GENERAL',
          outcome: body.reason || 'Manual flag update',
          details: `Review scheduled: ${body.reviewDate || 'None'}`
        }
      );
    }

    // Get updated client
    const updatedClient = await Client.findById(id);

    return successResponse({
      message: 'Flags updated successfully',
      changes: auditLog,
      autoTriggers: autoTriggers.length > 0 ? autoTriggers : undefined,
      currentFlags: updatedClient.flags,
      canPlaceOrder: updatedClient.canPlaceOrder(10000), // Test with sample amount
      reviewDate: body.reviewDate
    });

  } catch (error: any) {
    console.error('Error updating flags:', error);
    return errorResponse(error.message || 'Failed to update flags', 500);
  }
}
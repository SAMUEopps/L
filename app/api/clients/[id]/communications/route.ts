// app/api/clients/[id]/communications/route.ts

/**
 * CLIENT COMMUNICATIONS API
 * 
 * POST /api/clients/[id]/communications
 * Log communication with client
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Client } from '@/lib/models/Client';
import { Types } from 'mongoose';

const successResponse = (data: any, status = 200) => 
  NextResponse.json({ success: true, data }, { status });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

interface RouteParams {
  params: { id: string };
}

/**
 * @route   POST /api/clients/[id]/communications
 * @desc    Log communication with client
 * @access  Any authenticated staff
 * 
 * Request Body:
 * {
 *   "communicationType": "CALL" | "WHATSAPP" | "EMAIL" | "SMS" | "VISIT" | "MEETING",
 *   "direction": "INBOUND" | "OUTBOUND",
 *   "summary": "Discussed price increase on A4 paper",
 *   "details": "Full conversation notes...",
 *   "relatedTo": "ORDER" | "INVOICE" | "GENERAL" | "COMPLAINT",
 *   "relatedId": "order-id",
 *   "duration": 15,
 *   "outcome": "Agreement reached",
 *   "followUpDate": "2024-02-01",
 *   "attachments": ["recording-url", "email-pdf"]
 * }
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { id } = params;
    const body = await request.json();

    if (!Types.ObjectId.isValid(id)) {
      return errorResponse('Invalid client ID', 400);
    }

    // Validation
    if (!body.communicationType || !['CALL', 'WHATSAPP', 'EMAIL', 'SMS', 'VISIT', 'MEETING'].includes(body.communicationType)) {
      return errorResponse('Valid communication type required', 400);
    }

    if (!body.direction || !['INBOUND', 'OUTBOUND'].includes(body.direction)) {
      return errorResponse('Direction must be INBOUND or OUTBOUND', 400);
    }

    if (!body.summary || body.summary.length < 5) {
      return errorResponse('Summary is required (min 5 characters)', 400);
    }

    const client = await Client.findById(id);
    if (!client) {
      return errorResponse('Client not found', 404);
    }

    // Add communication using model method
    await client.logCommunication(
      body.communicationType,
      body.direction,
      body.summary,
      new Types.ObjectId(session.user.id),
      {
        relatedTo: body.relatedTo,
        relatedId: body.relatedId ? new Types.ObjectId(body.relatedId) : undefined,
        duration: body.duration,
        outcome: body.outcome,
        followUpDate: body.followUpDate ? new Date(body.followUpDate) : undefined,
        attachments: body.attachments
      }
    );

    // Check if high maintenance threshold reached
    const recentComms = client.communications.filter(
      (c: any) => c.timestamp > new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
    );
    
    if (recentComms.length > 20 && !client.flags.highMaintenance) {
      client.flags.highMaintenance = true;
      await client.save();
      
      // Notify manager
      console.log(`[ALERT] Client ${client.name} marked as high maintenance (${recentComms.length} communications in 30 days)`);
    }

    return successResponse({
      message: 'Communication logged successfully',
      communication: {
        timestamp: new Date(),
        communicationType: body.communicationType,
        direction: body.direction,
        summary: body.summary,
        staff: session.user.id,
        outcome: body.outcome
      },
      clientStats: {
        totalCommunications: client.communications.length,
        recent30Days: recentComms.length,
        highMaintenance: client.flags.highMaintenance
      }
    }, 201);

  } catch (error: any) {
    console.error('Error logging communication:', error);
    return errorResponse(error.message || 'Failed to log communication', 500);
  }
}

/**
 * @route   GET /api/clients/[id]/communications
 * @desc    Get communication history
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
    const { searchParams } = new URL(request.url);
    
    const limit = parseInt(searchParams.get('limit') || '20');
    const type = searchParams.get('type');
    const since = searchParams.get('since');

    if (!Types.ObjectId.isValid(id)) {
      return errorResponse('Invalid client ID', 400);
    }

    const client = await Client.findById(id)
      .select('communications')
      .populate('communications.staff', 'firstName lastName');

    if (!client) {
      return errorResponse('Client not found', 404);
    }

    let communications = client.communications;

    // Filter by type
    if (type) {
      communications = communications.filter((c: any) => c.communicationType === type);
    }

    // Filter by date
    if (since) {
      const sinceDate = new Date(since);
      communications = communications.filter((c: any) => c.timestamp >= sinceDate);
    }

    // Sort by timestamp desc and limit
    communications = communications
      .sort((a: any, b: any) => b.timestamp - a.timestamp)
      .slice(0, limit);

    return successResponse({
      communications: communications.map((c: any) => ({
        _id: c._id,
        timestamp: c.timestamp,
        communicationType: c.communicationType,
        direction: c.direction,
        summary: c.summary,
        staff: c.staff,
        duration: c.duration,
        outcome: c.outcome,
        relatedTo: c.relatedTo,
        followUpDate: c.followUpDate
      })),
      total: client.communications.length,
      filtered: communications.length
    });

  } catch (error: any) {
    console.error('Error fetching communications:', error);
    return errorResponse(error.message || 'Failed to fetch communications', 500);
  }
}
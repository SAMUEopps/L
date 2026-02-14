// app/api/time/records/[id]/interrupt/route.ts

/**
 * TASK INTERRUPTION API
 * 
 * POST /api/time/records/[id]/interrupt
 * Record an interruption to the task
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { TimeRecord, ActiveTask } from '@/lib/models/TimeRecord';
import { Types } from 'mongoose';

const successResponse = (data: any) => 
  NextResponse.json({ success: true, data });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

interface RouteParams {
  params: { id: string };
}

/**
 * @route   POST /api/time/records/[id]/interrupt
 * @desc    Record task interruption
 * @access  Staff (own tasks), Admin, System
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    const apiKey = request.headers.get('x-api-key');
    const isSystem = apiKey === process.env.INTERNAL_API_KEY;
    
    if (!session?.user && !isSystem) {
      return errorResponse('Unauthorized', 401);
    }

    const { id } = params;
    const body = await request.json();

    if (!Types.ObjectId.isValid(id)) {
      return errorResponse('Invalid record ID', 400);
    }

    if (!body.reason) {
      return errorResponse('Interruption reason required', 400);
    }

    const record = await TimeRecord.findById(id);
    if (!record) {
      return errorResponse('Record not found', 404);
    }

    // Permission check
    const isAdmin = session?.user?.role === 'admin';
    const isOwner = record.staff.toString() === session?.user?.id;
    
    if (!isAdmin && !isOwner && !isSystem) {
      return errorResponse('Access denied', 403);
    }

    // Check if already interrupted
    const lastInterruption = record.interruptions[record.interruptions.length - 1];
    if (lastInterruption && !lastInterruption.resumedAt) {
      return errorResponse('Task already interrupted, resume first', 409);
    }

    // Add interruption
    record.interruptions.push({
      startedAt: new Date(),
      reason: body.reason,
      interruptedBy: body.interruptedBy ? new Types.ObjectId(body.interruptedBy) : undefined
    });

    await record.save();

    // Update active task status
    await ActiveTask.findOneAndUpdate(
      { timeRecord: record._id },
      { 
        lastActivityAt: new Date(),
        status: 'INTERRUPTED'
      }
    );

    return successResponse({
      message: 'Interruption recorded',
      data: {
        interruptionId: record.interruptions[record.interruptions.length - 1]._id,
        startedAt: record.interruptions[record.interruptions.length - 1].startedAt,
        reason: body.reason,
        totalInterruptions: record.interruptions.length
      }
    });

  } catch (error: any) {
    console.error('Error recording interruption:', error);
    return errorResponse(error.message || 'Failed to record interruption', 500);
  }
}
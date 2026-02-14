// app/api/time/records/[id]/resume/route.ts

/**
 * RESUME TASK API
 * 
 * POST /api/time/records/[id]/resume
 * Resume task after interruption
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
 * @route   POST /api/time/records/[id]/resume
 * @desc    Resume task after interruption
 * @access  Staff (own tasks), Admin
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { id } = params;

    if (!Types.ObjectId.isValid(id)) {
      return errorResponse('Invalid record ID', 400);
    }

    const record = await TimeRecord.findById(id);
    if (!record) {
      return errorResponse('Record not found', 404);
    }

    // Permission check
    const isAdmin = session.user.role === 'admin';
    const isOwner = record.staff.toString() === session.user.id;
    
    if (!isAdmin && !isOwner) {
      return errorResponse('Access denied', 403);
    }

    // Find last interruption
    const lastInterruption = record.interruptions[record.interruptions.length - 1];
    if (!lastInterruption || lastInterruption.resumedAt) {
      return errorResponse('No active interruption to resume', 409);
    }

    // Resume
    const resumedAt = new Date();
    lastInterruption.resumedAt = resumedAt;
    lastInterruption.duration = Math.round(
      (resumedAt.getTime() - lastInterruption.startedAt.getTime()) / 60000
    );
    
    record.totalInterruptionTime += lastInterruption.duration;
    await record.save();

    // Update active task
    await ActiveTask.findOneAndUpdate(
      { timeRecord: record._id },
      { 
        lastActivityAt: resumedAt,
        status: 'ACTIVE'
      }
    );

    return successResponse({
      message: 'Task resumed',
      data: {
        interruptionDuration: lastInterruption.duration,
        totalInterruptionTime: record.totalInterruptionTime,
        resumedAt
      }
    });

  } catch (error: any) {
    console.error('Error resuming task:', error);
    return errorResponse(error.message || 'Failed to resume task', 500);
  }
}
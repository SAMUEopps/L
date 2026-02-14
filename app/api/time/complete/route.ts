// app/api/time/complete/route.ts

/**
 * COMPLETE TASK API
 * 
 * POST /api/time/complete
 * Finish task tracking and calculate efficiency metrics
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { TimeRecord, ActiveTask, DailySummary } from '@/lib/models/TimeRecord';
import { Types } from 'mongoose';

const successResponse = (data: any) => 
  NextResponse.json({ success: true, data });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   POST /api/time/complete
 * @desc    Complete task and calculate efficiency metrics
 * @access  System (internal API key) or authenticated staff
 * 
 * Request Body:
 * {
 *   "entityId": "order-id", // Required to find active task
 *   "outcome": "COMPLETED", // COMPLETED | ESCAPED | TRANSFERRED | INTERRUPTED | BATCHED
 *   "notes": "Customer requested expedited shipping"
 * }
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    // Authentication
    const apiKey = request.headers.get('x-api-key');
    const session = await getServerSession(authOptions);
    const isSystem = apiKey === process.env.INTERNAL_API_KEY;
    
    if (!isSystem && !session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const body = await request.json();

    if (!body.entityId) {
      return errorResponse('entityId required to identify task', 400);
    }

    const entityId = new Types.ObjectId(body.entityId);

    // Find active time record by entity
    // Try by staff ID if provided, otherwise search by entity
    const staffId = body.staff ? new Types.ObjectId(body.staff) : undefined;
    
    let query: any = {
      'taskContext.entityId': entityId,
      isInProgress: true
    };
    
    if (staffId) {
      query.staff = staffId;
    }

    const timeRecord = await TimeRecord.findOne(query).sort({ startedAt: -1 });

    if (!timeRecord) {
      return errorResponse('No active task found for this entity', 404);
    }

    // Complete the task
    const outcome = body.outcome || 'COMPLETED';
    const notes = body.notes;

    // Calculate completion metrics
    const completedAt = new Date();
    const rawDuration = Math.round(
      (completedAt.getTime() - timeRecord.startedAt.getTime()) / 60000
    );

    // Subtract interruption time
    const productiveDuration = rawDuration - timeRecord.totalInterruptionTime;

    // Calculate efficiency
    const expectedDuration = timeRecord.efficiency.expectedDuration;
    const variance = productiveDuration - expectedDuration;
    const variancePercent = Math.round((variance / expectedDuration) * 100);

    // Determine rating
    let rating: 'EXCEEDS' | 'MEETS' | 'BELOW' | 'CRITICAL';
    if (variancePercent <= -20) {
      rating = 'EXCEEDS';
    } else if (variancePercent <= 20) {
      rating = 'MEETS';
    } else if (variancePercent <= 50) {
      rating = 'BELOW';
    } else {
      rating = 'CRITICAL';
    }

    // Update record
    timeRecord.completedAt = completedAt;
    timeRecord.isInProgress = false;
    timeRecord.duration = rawDuration;
    timeRecord.outcome = outcome;
    timeRecord.notes = notes;
    timeRecord.efficiency.actualDuration = productiveDuration;
    timeRecord.efficiency.variance = variance;
    timeRecord.efficiency.variancePercent = variancePercent;
    timeRecord.efficiency.rating = rating;

    await timeRecord.save();

    // Remove active task
    await ActiveTask.deleteOne({ timeRecord: timeRecord._id });

    // Update daily summary
    await updateDailySummary(timeRecord);

    // Check for bottleneck
    const isBottleneck = variancePercent > 50;

    // Emit completion event
    console.log(`[TIME] Task completed: ${timeRecord.taskType}, Rating: ${rating}, Variance: ${variancePercent}%`);

    return successResponse({
      message: 'Task completed successfully',
      data: {
        _id: timeRecord._id,
        duration: rawDuration,
        productiveDuration,
        efficiency: {
          expectedDuration,
          actualDuration: productiveDuration,
          variance,
          variancePercent,
          rating
        },
        outcome,
        isBottleneck,
        interruptions: timeRecord.interruptions,
        dailySummaryUpdated: true,
        staffMetricsUpdated: true
      }
    });

  } catch (error: any) {
    console.error('Error completing task:', error);
    return errorResponse(error.message || 'Failed to complete task', 500);
  }
}

// Helper to update daily summary
async function updateDailySummary(record: any): Promise<void> {
  const startOfDay = new Date(record.date);
  startOfDay.setHours(0, 0, 0, 0);

  let summary = await DailySummary.findOne({
    staff: record.staff,
    date: startOfDay
  });

  if (!summary) {
    summary = new DailySummary({
      staff: record.staff,
      date: startOfDay,
      tasksByType: new Map()
    });
  }

  summary.totalTasks += 1;
  if (record.outcome === 'COMPLETED') {
    summary.completedTasks += 1;
  }

  summary.totalWorkingMinutes += record.duration;
  summary.productiveMinutes += (record.duration - record.totalInterruptionTime);
  summary.varianceTotal += record.efficiency.variance;

  // Count by type
  const currentCount = summary.tasksByType.get(record.taskType) || 0;
  summary.tasksByType.set(record.taskType, currentCount + 1);

  // Recalculate average efficiency
  const records = await TimeRecord.find({
    staff: record.staff,
    date: startOfDay,
    isInProgress: false
  });

  if (records.length > 0) {
    const avgEfficiency = records.reduce((sum, r) => {
      const expected = r.efficiency.expectedDuration || 1;
      const actual = r.efficiency.actualDuration || expected;
      return sum + (expected / actual) * 100;
    }, 0) / records.length;
    summary.averageEfficiency = Math.round(avgEfficiency);
  }

  // Identify bottlenecks
  const bottlenecks = records
    .filter((r: any) => r.efficiency.variancePercent > 50)
    .map((r: any) => r.taskType);
  
  summary.bottlenecks = [...new Set(bottlenecks)];

  await summary.save();
}
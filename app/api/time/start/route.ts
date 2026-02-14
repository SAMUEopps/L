// app/api/time/start/route.ts

/**
 * START TASK TRACKING API
 * 
 * POST /api/time/start
 * Begin tracking a new task (called automatically by other modules)
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { TimeRecord, ActiveTask } from '@/lib/models/TimeRecord';
import { Types } from 'mongoose';

const successResponse = (data: any, status = 200) => 
  NextResponse.json({ success: true, data }, { status });

const errorResponse = (message: string, status = 400, details?: any) => 
  NextResponse.json({ success: false, error: message, details }, { status });

/**
 * @route   POST /api/time/start
 * @desc    Start tracking a new task automatically
 * @access  System (internal API key) or authenticated staff
 * 
 * Request Body:
 * {
 *   "staff": "staff-id",
 *   "taskType": "ORDER_PROCESSING",
 *   "context": {
 *     "module": "ORDER",
 *     "entityId": "order-id",
 *     "entityNumber": "ORD-2024-005678",
 *     "entityStatus": "PENDING",
 *     "clientId": "client-id",
 *     "clientName": "Acme Corporation"
 *   },
 *   "description": "Creating order for Acme Corporation (3 items)",
 *   "device": {
 *     "deviceId": "TABLET-001",
 *     "type": "TABLET",
 *     "browser": "Chrome/120.0",
 *     "os": "Android 14"
 *   },
 *   "location": {
 *     "type": "OFFICE",
 *     "name": "Main Office",
 *     "ipAddress": "192.168.1.45"
 *   },
 *   "options": {
 *     "batchId": "batch-id",
 *     "batchInfo": { "taskCount": 5, "batchIndex": 0 }
 *   }
 * }
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    // Authentication: System API key or staff session
    const apiKey = request.headers.get('x-api-key');
    const session = await getServerSession(authOptions);
    const isSystem = apiKey === process.env.INTERNAL_API_KEY;
    
    if (!isSystem && !session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const body = await request.json();

    // Validation
    if (!body.staff || !Types.ObjectId.isValid(body.staff)) {
      return errorResponse('Valid staff ID required', 400);
    }

    const validTaskTypes = [
      'ORDER_PROCESSING', 'ORDER_CONFIRMATION', 'PACKING', 'DELIVERY',
      'PRICE_CHECK', 'CLIENT_CALL', 'CLIENT_MESSAGE', 'STOCK_CHECK',
      'DOCUMENT_ISSUANCE', 'PAYMENT_PROCESSING', 'DISPUTE_RESOLUTION',
      'PRODUCT_RESEARCH', 'REPORT_GENERATION'
    ];

    if (!body.taskType || !validTaskTypes.includes(body.taskType)) {
      return errorResponse('Valid task type required', 400);
    }

    if (!body.context?.module || !body.context?.entityId) {
      return errorResponse('Task context with module and entityId required', 400);
    }

    const staffId = new Types.ObjectId(body.staff);

    // Check for existing active task and auto-complete if needed
    const existingActive = await ActiveTask.findOne({ staff: staffId });
    
    if (existingActive) {
      const previousRecord = await TimeRecord.findById(existingActive.timeRecord);
      if (previousRecord && previousRecord.isInProgress) {
        // Auto-complete previous task as "BATCHED"
        await previousRecord.complete('BATCHED', 'Auto-completed: started new task');
        console.log(`[TIME] Auto-completed previous task for staff ${staffId}`);
      }
    }

    // Calculate expected duration with context adjustments
    const baseDuration = getBenchmark(body.taskType);
    const adjustedDuration = adjustBenchmark(
      body.taskType, 
      baseDuration, 
      body.context,
      body.options?.batchInfo
    );

    // Create time record
    const timeRecord = new TimeRecord({
      staff: staffId,
      date: new Date(),
      taskType: body.taskType,
      taskContext: {
        module: body.context.module,
        entityId: new Types.ObjectId(body.context.entityId),
        entityNumber: body.context.entityNumber || 'UNKNOWN',
        entityStatus: body.context.entityStatus,
        clientId: body.context.clientId ? new Types.ObjectId(body.context.clientId) : undefined,
        clientName: body.context.clientName
      },
      description: body.description || `${body.taskType} task`,
      startedAt: new Date(),
      isInProgress: true,
      efficiency: {
        expectedDuration: adjustedDuration,
        actualDuration: 0,
        variance: 0,
        variancePercent: 0,
        rating: 'MEETS'
      },
      device: {
        deviceId: body.device?.deviceId || 'UNKNOWN',
        type: body.device?.type || 'DESKTOP',
        browser: body.device?.browser,
        os: body.device?.os
      },
      location: {
        type: body.location?.type || 'OFFICE',
        name: body.location?.name,
        ipAddress: body.location?.ipAddress
      },
      interruptions: [],
      totalInterruptionTime: 0,
      outcome: 'COMPLETED', // Will be updated on completion
      batchInfo: body.options?.batchId ? {
        isBatched: true,
        batchId: new Types.ObjectId(body.options.batchId),
        taskCount: body.options.batchInfo?.taskCount,
        batchIndex: body.options.batchInfo?.batchIndex
      } : { isBatched: false },
      createdBy: staffId,
      autoGenerated: true
    });

    await timeRecord.save();

    // Create active task entry for real-time tracking
    const estimatedCompletion = new Date(Date.now() + adjustedDuration * 60000);
    
    await ActiveTask.findOneAndUpdate(
      { staff: staffId },
      {
        staff: staffId,
        timeRecord: timeRecord._id,
        startedAt: new Date(),
        taskType: body.taskType,
        description: timeRecord.description,
        context: timeRecord.taskContext,
        lastActivityAt: new Date(),
        estimatedCompletion
      },
      { upsert: true, new: true }
    );

    // Emit real-time event (WebSocket would be here)
    console.log(`[TIME] Task started: ${body.taskType} for staff ${staffId}`);

    return successResponse({
      message: 'Task tracking started',
      data: {
        _id: timeRecord._id,
        staff: timeRecord.staff,
        taskType: timeRecord.taskType,
        description: timeRecord.description,
        startedAt: timeRecord.startedAt,
        isInProgress: true,
        efficiency: {
          expectedDuration: adjustedDuration,
          actualDuration: 0,
          variance: 0,
          rating: 'MEETS'
        },
        estimatedCompletion,
        activeTaskId: existingActive?._id || timeRecord._id,
        context: timeRecord.taskContext,
        warnings: existingActive ? ['Previous task auto-completed'] : undefined
      }
    }, 201);

  } catch (error: any) {
    console.error('Error starting task:', error);
    return errorResponse(error.message || 'Failed to start task tracking', 500);
  }
}

// Benchmark configuration
const TASK_BENCHMARKS: Record<string, number> = {
  'ORDER_PROCESSING': 15,
  'ORDER_CONFIRMATION': 5,
  'PACKING': 30,
  'DELIVERY': 60,
  'PRICE_CHECK': 3,
  'CLIENT_CALL': 10,
  'CLIENT_MESSAGE': 5,
  'STOCK_CHECK': 5,
  'DOCUMENT_ISSUANCE': 10,
  'PAYMENT_PROCESSING': 5,
  'DISPUTE_RESOLUTION': 30,
  'PRODUCT_RESEARCH': 45,
  'REPORT_GENERATION': 20
};

function getBenchmark(taskType: string): number {
  return TASK_BENCHMARKS[taskType] || 15;
}

function adjustBenchmark(
  taskType: string, 
  baseDuration: number, 
  context: any,
  batchInfo?: any
): number {
  let adjusted = baseDuration;

  // Adjust for item count in orders/packing
  if ((taskType === 'ORDER_PROCESSING' || taskType === 'PACKING') && context.itemCount) {
    const threshold = taskType === 'ORDER_PROCESSING' ? 5 : 10;
    const extraItems = Math.max(0, context.itemCount - threshold);
    const perItemTime = taskType === 'ORDER_PROCESSING' ? 2 : 5;
    adjusted += extraItems * perItemTime;
  }

  // Adjust for message length
  if (taskType === 'CLIENT_MESSAGE' && context.messageLength) {
    adjusted += Math.floor(context.messageLength / 100);
  }

  // Batch processing discount
  if (batchInfo && batchInfo.taskCount > 1) {
    adjusted = Math.round(adjusted * 0.8); // 20% faster per task in batch
  }

  return Math.round(adjusted);
}
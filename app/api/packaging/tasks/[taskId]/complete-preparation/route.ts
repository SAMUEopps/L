// app/api/packaging/tasks/[taskId]/complete-preparation/route.ts

/**
 * COMPLETE PREPARATION API
 * 
 * POST /api/packaging/tasks/:taskId/complete-preparation
 * Transitions: PREPARATION → VERIFICATION
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { PackagingTask, PackingStation } from '@/lib/models/PackagingFlow';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   POST /api/packaging/tasks/:taskId/complete-preparation
 * @desc    Complete preparation and start verification stage
 * @access  Packing staff (assigned), Admin
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     task: IPackagingTask,
 *     verificationRequirements: {
 *       totalItems: number,
 *       differentVerifier: boolean,
 *       photoRequired: boolean
 *     }
 *   }
 * }
 */
export async function POST(
  request: NextRequest,
  { params }: { params: { taskId: string } }
) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const task = await PackagingTask.findOne({ taskId: params.taskId })
      .populate('order', 'items total');

    if (!task) {
      return errorResponse('Task not found', 404);
    }

    if (task.stages.preparation.status !== 'IN_PROGRESS') {
      return errorResponse('Preparation not in progress', 409);
    }

    const userId = session.user.id;

    // Verify all items gathered
    const requiredItems = task.order?.items?.length || 0;
    const gatheredItems = task.stages.preparation.itemsGathered.length;

    if (gatheredItems < requiredItems) {
      return errorResponse(
        `Cannot complete: Only ${gatheredItems} of ${requiredItems} items gathered`,
        400,
        { gathered: gatheredItems, required: requiredItems }
      );
    }

    // Validate quantities match
    for (const orderItem of task.order.items) {
      const gathered = task.stages.preparation.itemsGathered.find(
        (g: any) => g.sku === orderItem.sku
      );
      
      if (!gathered) {
        return errorResponse(`Item ${orderItem.sku} not gathered`, 400);
      }
      
      if (gathered.quantityGathered < orderItem.quantity) {
        return errorResponse(
          `Insufficient quantity for ${orderItem.sku}: gathered ${gathered.quantityGathered}, need ${orderItem.quantity}`,
          400
        );
      }
    }

    // Complete preparation stage
    task.stages.preparation.status = 'COMPLETED';
    task.stages.preparation.completedAt = new Date();
    task.stages.preparation.durationMinutes = Math.round(
      (task.stages.preparation.completedAt.getTime() - task.stages.preparation.startedAt!.getTime()) / 60000
    );

    // Start verification stage
    task.stages.verification.status = 'IN_PROGRESS';
    task.stages.verification.startedAt = new Date();
    task.overallStatus = 'VERIFYING';

    // Double verification: Different staff for high-value or if available
    const needsSupervisor = task.order?.total > 50000;
    if (needsSupervisor && !task.supervisedBy) {
      // Assign supervisor for verification
      // task.supervisedBy = await findAvailableSupervisor();
    }

    task.statusHistory.push({
      status: 'VERIFYING',
      changedBy: new Types.ObjectId(userId),
      reason: 'Preparation complete, starting verification'
    });

    await task.save();

    // Free up station
    await PackingStation.findOneAndUpdate(
      { stationId: task.stages.preparation.location },
      { currentTask: null, $inc: { tasksCompletedToday: 1 } }
    );

    // Log time
    console.log(`[TimeLog] PREPARATION_COMPLETE: ${params.taskId}`);

    const populatedTask = await PackagingTask.findById(task._id)
      .populate('order', 'orderNumber items')
      .populate('assignedTo', 'firstName lastName');

    return successResponse({
      task: populatedTask,
      verificationRequirements: {
        totalItems: requiredItems,
        differentVerifier: needsSupervisor,
        photoRequired: true,
        barcodeScanRequired: true,
        mismatchLock: true // Any mismatch stops the process
      },
      message: 'Preparation complete. Begin verification - scan each item barcode.'
    });

  } catch (error: any) {
    console.error('Error completing preparation:', error);
    return errorResponse(error.message || 'Failed to complete preparation', 500);
  }
}
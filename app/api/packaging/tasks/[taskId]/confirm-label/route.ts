// app/api/packaging/tasks/[taskId]/confirm-label/route.ts

/**
 * CONFIRM LABEL AFFIXED API
 * 
 * POST /api/packaging/tasks/:taskId/confirm-label
 * Transitions: LABELING → READY
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { PackagingTask } from '@/lib/models/PackagingFlow';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   POST /api/packaging/tasks/:taskId/confirm-label
 * @desc    Confirm label is affixed to package
 * @access  Packing staff
 * 
 * @body    {
 *            labelPhoto: string,  // Photo of affixed label on package
 *            notes?: string
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     task: IPackagingTask,
 *     status: 'READY',
 *     message: string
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

    const task = await PackagingTask.findOne({ taskId: params.taskId });
    if (!task) {
      return errorResponse('Task not found', 404);
    }

    if (task.stages.labeling.status !== 'IN_PROGRESS') {
      return errorResponse('Labeling not in progress', 409);
    }

    // CRITICAL: Must have scanned label before affixing
    if (!task.stages.labeling.labels.destination.scannedConfirmation) {
      return errorResponse(
        'SECURITY_VIOLATION',
        400,
        {
          message: 'Label was not scanned before affixing. This is a security violation.',
          requirement: 'You MUST scan the label barcode BEFORE affixing to the package.',
          currentStatus: 'Label scanned: NO',
          action: 'Remove label, scan it, then re-affix and take new photo.',
          systemLocked: true
        }
      );
    }

    const body = await request.json();
    const userId = session.user.id;

    // Require photo of affixed label
    if (!body.labelPhoto) {
      return errorResponse('Photo of affixed label is required', 400);
    }

    // Complete labeling stage
    task.stages.labeling.status = 'COMPLETED';
    task.stages.labeling.completedAt = new Date();
    task.stages.labeling.durationMinutes = Math.round(
      (task.stages.labeling.completedAt.getTime() - task.stages.labeling.startedAt!.getTime()) / 60000
    );
    task.stages.labeling.labelVerificationPhoto = body.labelPhoto;

    task.overallStatus = 'READY';

    task.quality.labelingTimeMinutes = task.stages.labeling.durationMinutes;

    task.statusHistory.push({
      status: 'READY',
      changedBy: new Types.ObjectId(userId),
      reason: 'Labeling complete. Package ready for handoff.'
    });

    await task.save();

    // Notify client
    try {
      await fetch(`${process.env.NEXT_PUBLIC_API_URL}/api/messaging/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: task.order?.client,
          template: 'package_ready',
          variables: {
            orderNumber: task.order?.orderNumber,
            trackingNumber: task.stages.labeling.labels.destination.barcode
          }
        })
      });
    } catch (err) {
      console.log('Client notification failed:', err);
    }

    const populatedTask = await PackagingTask.findById(task._id)
      .populate('order', 'orderNumber client');

    return successResponse({
      task: populatedTask,
      status: 'READY',
      trackingNumber: task.stages.labeling.labels.destination.barcode,
      message: 'Package ready for delivery handoff. Call handoff endpoint when driver arrives.'
    });

  } catch (error: any) {
    console.error('Error confirming label:', error);
    return errorResponse(error.message || 'Failed to confirm label', 500);
  }
}
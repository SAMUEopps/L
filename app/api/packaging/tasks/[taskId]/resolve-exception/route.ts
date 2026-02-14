// app/api/packaging/tasks/[taskId]/resolve-exception/route.ts

/**
 * RESOLVE EXCEPTION API
 * 
 * POST /api/packaging/tasks/:taskId/resolve-exception
 * Resolve mismatch or other exception to resume workflow
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { PackagingTask } from '@/lib/models/PackagingFlow';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   POST /api/packaging/tasks/:taskId/resolve-exception
 * @desc    Resolve active exception and resume workflow
 * @access  Supervisors, Admin (cannot be the original packer for mismatches)
 * 
 * @body    {
 *            exceptionId: string,
 *            resolution: 'CORRECTED' | 'CLIENT_NOTIFIED' | 'SUPERVISOR_APPROVED' | 
 *                      'ORDER_SPLIT' | 'SOURCE_ALTERNATIVE',
 *            notes: string,
 *            newSku?: string,           // If corrected with different item
 *            clientApproved?: boolean   // For substitutions
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     task: IPackagingTask,
 *     resumedStage: string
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

    const userRole = session.user.role;
    const userId = session.user.id;

    // Only supervisors and admin can resolve exceptions
    if (!['supervisor', 'manager', 'admin'].includes(userRole)) {
      return errorResponse('Only supervisors can resolve exceptions', 403);
    }

    const task = await PackagingTask.findOne({ taskId: params.taskId });
    if (!task) {
      return errorResponse('Task not found', 404);
    }

    if (task.overallStatus !== 'EXCEPTION') {
      return errorResponse('No active exception to resolve', 409);
    }

    const body = await request.json();

    if (!body.exceptionId || !body.resolution) {
      return errorResponse('exceptionId and resolution are required', 400);
    }

    // Find the exception
    const exception = task.exceptions.find(
      (e: any) => e._id.toString() === body.exceptionId
    );

    if (!exception) {
      return errorResponse('Exception not found', 404);
    }

    // Separation of duties: Cannot resolve your own detected exception
    if (exception.detectedBy.toString() === userId && exception.exceptionType === 'WRONG_ITEM_DETECTED') {
      return errorResponse(
        'Cannot resolve your own mismatch detection. Another supervisor must verify.',
        403
      );
    }

    // Validate resolution based on type
    if (exception.exceptionType === 'WRONG_ITEM_DETECTED') {
      const validResolutions = ['CORRECTED', 'CLIENT_NOTIFIED', 'SUPERVISOR_APPROVED'];
      if (!validResolutions.includes(body.resolution)) {
        return errorResponse(
          `Invalid resolution for wrong item. Must be: ${validResolutions.join(', ')}`,
          400
        );
      }

      if (body.resolution === 'CLIENT_NOTIFIED' && !body.clientApproved) {
        return errorResponse('Client approval required for substitution', 400);
      }
    }

    // Update exception with resolution
    exception.resolution.status = 'RESOLVED';
    exception.resolution.resolvedBy = new Types.ObjectId(userId);
    exception.resolution.resolvedAt = new Date();
    exception.resolution.action = body.resolution;
    exception.resolution.actionNotes = body.notes;

    // Update the verified item record
    const itemCheck = task.stages.verification.itemChecks.find(
      (ic: any) => ic.mismatch?.detected && !ic.mismatch?.resolution
    );

    if (itemCheck) {
      itemCheck.mismatch.resolvedBy = new Types.ObjectId(userId);
      itemCheck.mismatch.resolution = body.resolution;
      itemCheck.mismatch.resolvedAt = new Date();

      // If corrected with new SKU, update the record
      if (body.newSku && body.resolution === 'CORRECTED') {
        itemCheck.sku = body.newSku;
        itemCheck.mismatch.scannedSku = body.newSku;
      }
    }

    // Resume workflow based on resolution
    let resumedStage = task.previousStatus || 'VERIFYING';

    switch (body.resolution) {
      case 'CORRECTED':
        // Continue verification with corrected item
        task.overallStatus = 'VERIFYING';
        break;
        
      case 'CLIENT_NOTIFIED':
        // Continue with substitution noted
        task.overallStatus = 'VERIFYING';
        // Add note to order
        break;
        
      case 'SUPERVISOR_APPROVED':
        // Mark as supervisor override
        task.stages.verification.verificationMethod = 'SUPERVISOR_OVERRIDE';
        task.stages.verification.overrideReason = body.notes;
        task.overallStatus = 'VERIFYING';
        break;
        
      case 'ORDER_SPLIT':
        // Create new task for remaining items
        // This would split the order
        task.overallStatus = 'VERIFYING';
        break;
        
      case 'SOURCE_ALTERNATIVE':
        // Wait for alternative stock
        exception.resolution.status = 'RESOLVED'; // But task might still wait
        task.overallStatus = 'PREPARING'; // Go back to preparation
        resumedStage = 'PREPARING';
        break;
    }

    task.currentException = undefined;

    task.statusHistory.push({
      status: task.overallStatus,
      changedBy: new Types.ObjectId(userId),
      reason: `Exception resolved: ${body.resolution} - ${body.notes}`
    });

    await task.save();

    // Notify client if needed
    if (body.resolution === 'CLIENT_NOTIFIED' || exception.exceptionType === 'STOCK_SHORTAGE') {
      // Send delay notification
    }

    const populatedTask = await PackagingTask.findById(task._id)
      .populate('exceptions.resolution.resolvedBy', 'firstName lastName');

    return successResponse({
      task: populatedTask,
      resolvedException: exception,
      resumedStage,
      message: `Exception resolved. Workflow resumed at ${resumedStage}.`
    });

  } catch (error: any) {
    console.error('Error resolving exception:', error);
    return errorResponse(error.message || 'Failed to resolve exception', 500);
  }
}
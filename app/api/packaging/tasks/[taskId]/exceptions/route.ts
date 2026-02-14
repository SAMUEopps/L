// app/api/packaging/tasks/[taskId]/exceptions/route.ts

/**
 * CREATE EXCEPTION API
 * 
 * POST /api/packaging/tasks/:taskId/exceptions
 * Create new exception during packaging workflow
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { PackagingTask } from '@/lib/models/PackagingFlow';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   POST /api/packaging/tasks/:taskId/exceptions
 * @desc    Create packaging exception (stock shortage, damaged item, etc.)
 * @access  Packing staff, Supervisors
 * 
 * @body    {
 *            exceptionType: 'STOCK_SHORTAGE' | 'ITEM_DAMAGED' | 'WRONG_ITEM_DETECTED' |
 *                          'CLIENT_CHANGE_REQUEST' | 'PACKING_DELAY' | 'EQUIPMENT_FAILURE' |
 *                          'STAFF_UNAVAILABLE' | 'DESTINATION_ISSUE',
 *            description: string,
 *            severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL',
 *            photos?: string[],
 *            stage?: 'PREPARATION' | 'VERIFICATION' | 'LABELING' | 'HANDOFF'
 *          }
 * 
 * @response 201 {
 *   success: true,
 *   data: {
 *     exception: IPackagingException,
 *     task: IPackagingTask,
 *     alertsSent: string[]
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
      .populate('order', 'orderNumber client total')
      .populate('assignedTo', 'firstName lastName');

    if (!task) {
      return errorResponse('Task not found', 404);
    }

    // Authorization: Must be assigned to task or supervisor
    const isAuthorized = 
      task.assignedTo?._id?.toString() === session.user.id ||
      ['supervisor', 'manager', 'admin'].includes(session.user.role);

    if (!isAuthorized) {
      return errorResponse('Not authorized to create exceptions for this task', 403);
    }

    const body = await request.json();
    const userId = session.user.id;

    // Validate required fields
    if (!body.exceptionType || !body.description) {
      return errorResponse('exceptionType and description are required', 400);
    }

    // Determine current stage if not specified
    const currentStage = body.stage || getCurrentStageFromTask(task);

    // Create exception using the model method
    const exceptionId = await task.createException(
      body.exceptionType,
      body.description,
      body.severity || 'MEDIUM',
      new Types.ObjectId(userId),
      body.photos
    );

    // Reload to get populated exception
    const updatedTask = await PackagingTask.findOne({ taskId: params.taskId })
      .populate('exceptions.detectedBy', 'firstName lastName');

    const createdException = updatedTask?.exceptions.find(
      (e: any) => e._id.toString() === exceptionId.toString()
    );

    // Send alerts based on severity
    const alertsSent: string[] = [];
    
    if (['HIGH', 'CRITICAL'].includes(body.severity)) {
      // Notify supervisor immediately
      await notifySupervisor(task, createdException);
      alertsSent.push('supervisor');
    }

    if (['STOCK_SHORTAGE', 'CLIENT_CHANGE_REQUEST', 'PACKING_DELAY'].includes(body.exceptionType)) {
      // Notify client of delay
      await notifyClientOfDelay(task, createdException);
      alertsSent.push('client');
    }

    if (body.exceptionType === 'EQUIPMENT_FAILURE') {
      // Notify maintenance
      await notifyMaintenance(task, createdException);
      alertsSent.push('maintenance');
    }

    return successResponse({
      exception: createdException,
      task: updatedTask,
      taskLocked: task.overallStatus === 'EXCEPTION',
      alertsSent,
      message: `Exception created. Task status: ${task.overallStatus}. Alerts sent to: ${alertsSent.join(', ')}`
    }, 201);

  } catch (error: any) {
    console.error('Error creating exception:', error);
    return errorResponse(error.message || 'Failed to create exception', 500);
  }
}

// Helper functions
function getCurrentStageFromTask(task: any): string {
  if (task.stages?.preparation?.status === 'IN_PROGRESS') return 'PREPARATION';
  if (task.stages?.verification?.status === 'IN_PROGRESS') return 'VERIFICATION';
  if (task.stages?.labeling?.status === 'IN_PROGRESS') return 'LABELING';
  if (task.stages?.handoff?.status === 'IN_PROGRESS') return 'HANDOFF';
  return 'PREPARATION';
}

async function notifySupervisor(task: any, exception: any): Promise<void> {
  try {
    await fetch(`${process.env.NEXT_PUBLIC_API_URL}/api/messaging/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'PACKAGING_EXCEPTION',
        priority: exception.severity,
        message: `Exception in ${task.taskId}: ${exception.exceptionType}`,
        details: {
          taskId: task.taskId,
          orderNumber: task.order?.orderNumber,
          exceptionType: exception.exceptionType,
          description: exception.description,
          detectedBy: exception.detectedBy?.firstName + ' ' + exception.detectedBy?.lastName
        }
      })
    });
  } catch (err) {
    console.log('Supervisor notification failed:', err);
  }
}

async function notifyClientOfDelay(task: any, exception: any): Promise<void> {
  try {
    await fetch(`${process.env.NEXT_PUBLIC_API_URL}/api/messaging/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId: task.order?.client,
        template: 'delivery_delay',
        variables: {
          orderNumber: task.order?.orderNumber,
          reason: exception.description,
          newEstimatedDelivery: 'TBD' // Would calculate based on resolution
        }
      })
    });
  } catch (err) {
    console.log('Client notification failed:', err);
  }
}

async function notifyMaintenance(task: any, exception: any): Promise<void> {
  console.log(`[Maintenance Alert] Station ${task.stages?.preparation?.location}: ${exception.description}`);
}
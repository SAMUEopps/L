// app/api/packaging/tasks/[taskId]/start-preparation/route.ts

/**
 * START PREPARATION API
 * 
 * POST /api/packaging/tasks/:taskId/start-preparation
 * Transitions: QUEUED → PREPARING
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { PackagingTask, PackingStation } from '@/lib/models/PackagingFlow';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   POST /api/packaging/tasks/:taskId/start-preparation
 * @desc    Claim task and start preparation stage
 * @access  Packing staff, Admin
 * 
 * @body    {
 *            stationId: string (e.g., "PACK-01")
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     task: IPackagingTask,
 *     pickList: Array<{
 *       lineNumber: number,
 *       sku: string,
 *       name: string,
 *       quantityRequired: number,
 *       location: string,
 *       photo?: string
 *     }>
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

    const allowedRoles = ['packaging', 'admin', 'supervisor'];
    if (!allowedRoles.includes(session.user.role)) {
      return errorResponse('Only packing staff can start preparation', 403);
    }

    const task = await PackagingTask.findOne({ taskId: params.taskId })
      .populate('order', 'items');

    if (!task) {
      return errorResponse('Task not found', 404);
    }

    if (task.overallStatus !== 'QUEUED') {
      return errorResponse(
        `Task must be in QUEUED status (current: ${task.overallStatus})`,
        409
      );
    }

    const body = await request.json();
    const userId = session.user.id;

    // Validate station
    const station = await PackingStation.findOne({ stationId: body.stationId });
    if (!station) {
      return errorResponse(`Station ${body.stationId} not found`, 404);
    }

    if (!station.isActive) {
      return errorResponse('Station is not active', 400);
    }

    // Check if station is available
    if (station.currentTask && station.currentTask.toString() !== task._id.toString()) {
      return errorResponse('Station is currently busy with another task', 409);
    }

    // Update task
    task.assignedTo = new Types.ObjectId(userId);
    task.stages.preparation.status = 'IN_PROGRESS';
    task.stages.preparation.startedAt = new Date();
    task.stages.preparation.location = body.stationId;
    task.overallStatus = 'PREPARING';

    task.statusHistory.push({
      status: 'PREPARING',
      changedBy: new Types.ObjectId(userId),
      reason: `Started preparation at ${body.stationId}`
    });

    await task.save();

    // Update station
    station.currentTask = task._id;
    await station.save();

    // Generate pick list from order items
    const pickList = task.order.items.map((item: any, index: number) => ({
      lineNumber: index + 1,
      sku: item.sku,
      name: item.name,
      quantityRequired: item.quantity,
      location: 'A-12-B', // Would fetch from Product.location
      photo: item.product?.photos?.[0]
    }));

    // Log to Time Management
    console.log(`[TimeLog] PACKING_STARTED: ${params.taskId} by ${userId}`);

    // Notify supervisor
    if (task.supervisedBy) {
      // Send notification
    }

    const populatedTask = await PackagingTask.findById(task._id)
      .populate('assignedTo', 'firstName lastName')
      .populate('order', 'orderNumber client');

    return successResponse({
      task: populatedTask,
      pickList,
      station: {
        stationId: station.stationId,
        name: station.name,
        equipment: station.equipment
      },
      message: 'Preparation started. Begin gathering items from pick list.'
    });

  } catch (error: any) {
    console.error('Error starting preparation:', error);
    return errorResponse(error.message || 'Failed to start preparation', 500);
  }
}
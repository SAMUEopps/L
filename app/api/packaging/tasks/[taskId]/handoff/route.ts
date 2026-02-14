// app/api/packaging/tasks/[taskId]/handoff/route.ts

/**
 * HANDOFF API
 * 
 * POST /api/packaging/tasks/:taskId/handoff
 * Transitions: READY → HANDED_OFF
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { PackagingTask } from '@/lib/models/PackagingFlow';
import { Order } from '@/lib/models/Order';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   POST /api/packaging/tasks/:taskId/handoff
 * @desc    Hand off package to delivery driver/courier
 * @access  Packing staff, Delivery staff, Admin
 * 
 * @body    {
 *            handoffMethod: 'INTERNAL_DRIVER' | 'COURIER' | 'CLIENT_PICKUP' | 'THIRD_PARTY',
 *            handedTo?: string (ObjectId),      // For internal driver
 *            courierName?: string,               // For external courier
 *            courierTrackingNumber?: string,     // Courier's tracking
 *            vehicleInfo?: string,                // "KBC 123X - White Van"
 *            confirmationPhoto: string,           // Package + driver + vehicle
 *            recipientName?: string,
 *            gpsLocation?: { lat: number, lng: number },
 *            notes?: string
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     task: IPackagingTask,
 *     trackingNumber: string,
 *     deliveryStatus: string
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
      .populate('order', 'orderNumber client destination');

    if (!task) {
      return errorResponse('Task not found', 404);
    }

    if (task.overallStatus !== 'READY') {
      return errorResponse(
        `Package must be READY before handoff (current: ${task.overallStatus})`,
        409
      );
    }

    const body = await request.json();
    const userId = session.user.id;

    // Validate handoff method
    const validMethods = ['INTERNAL_DRIVER', 'COURIER', 'CLIENT_PICKUP', 'THIRD_PARTY'];
    if (!validMethods.includes(body.handoffMethod)) {
      return errorResponse(`Invalid handoff method. Must be: ${validMethods.join(', ')}`, 400);
    }

    // For internal driver, must specify who
    if (body.handoffMethod === 'INTERNAL_DRIVER' && !body.handedTo) {
      return errorResponse('Internal driver ID required', 400);
    }

    // Require confirmation photo
    if (!body.confirmationPhoto) {
      return errorResponse('Confirmation photo required (package + driver + vehicle)', 400);
    }

    // Complete handoff stage
    task.stages.handoff.status = 'COMPLETED';
    task.stages.handoff.completedAt = new Date();
    task.stages.handoff.handoffMethod = body.handoffMethod;
    task.stages.handoff.handedTo = body.handedTo ? new Types.ObjectId(body.handedTo) : undefined;
    task.stages.handoff.courierName = body.courierName;
    task.stages.handoff.courierTrackingNumber = body.courierTrackingNumber;
    task.stages.handoff.vehicleInfo = body.vehicleInfo;
    task.stages.handoff.confirmation = {
      photo: body.confirmationPhoto,
      recipientName: body.recipientName,
      timestamp: new Date(),
      gpsLocation: body.gpsLocation
    } as any;

    task.overallStatus = 'HANDED_OFF';

    // Set up delivery tracking
    task.deliveryTracking = {
      trackingNumber: task.stages.labeling.labels.destination.barcode,
      courier: body.courierName || 'Internal Driver',
      estimatedDelivery: new Date(Date.now() + 24 * 60 * 60 * 1000),
      deliveryAttempts: 0
    };

    task.statusHistory.push({
      status: 'HANDED_OFF',
      changedBy: new Types.ObjectId(userId),
      reason: `Handed to ${body.handoffMethod}: ${body.courierName || body.vehicleInfo || body.handedTo}`
    });

    await task.save();

    // Update order status
    await Order.findByIdAndUpdate(task.order, { status: 'IN_TRANSIT' });

    // Notify client
    try {
      await fetch(`${process.env.NEXT_PUBLIC_API_URL}/api/messaging/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: task.order?.client,
          template: 'order_dispatched',
          variables: {
            orderNumber: task.order?.orderNumber,
            trackingNumber: task.deliveryTracking.trackingNumber,
            estimatedDelivery: task.deliveryTracking.estimatedDelivery
          }
        })
      });
    } catch (err) {
      console.log('Dispatch notification failed:', err);
    }

    // Update document status
    try {
      await fetch(`${process.env.NEXT_PUBLIC_API_URL}/api/documents/_packaging-update`, {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          'X-Internal-API-Key': process.env.INTERNAL_API_KEY || ''
        },
        body: JSON.stringify({
          orderId: task.order,
          status: 'IN_TRANSIT',
          trackingNumber: task.deliveryTracking.trackingNumber
        })
      });
    } catch (err) {
      console.log('Documents update failed:', err);
    }

    const populatedTask = await PackagingTask.findById(task._id)
      .populate('stages.handoff.handedTo', 'firstName lastName phone')
      .populate('order', 'orderNumber client');

    return successResponse({
      task: populatedTask,
      trackingNumber: task.deliveryTracking.trackingNumber,
      deliveryStatus: 'IN_TRANSIT',
      estimatedDelivery: task.deliveryTracking.estimatedDelivery,
      message: 'Package handed off. Delivery tracking active.'
    });

  } catch (error: any) {
    console.error('Error in handoff:', error);
    return errorResponse(error.message || 'Handoff failed', 500);
  }
}
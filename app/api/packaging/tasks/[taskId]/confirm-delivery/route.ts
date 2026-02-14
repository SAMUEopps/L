// app/api/packaging/tasks/[taskId]/confirm-delivery/route.ts

/**
 * CONFIRM DELIVERY API
 * 
 * POST /api/packaging/tasks/:taskId/confirm-delivery
 * Transitions: HANDED_OFF → DELIVERED
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { PackagingTask } from '@/lib/models/PackagingFlow';
import { Order } from '@/lib/models/Order';
import { Client } from '@/lib/models/Client';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   POST /api/packaging/tasks/:taskId/confirm-delivery
 * @desc    Confirm successful delivery to client
 * @access  Delivery staff, Admin
 * 
 * @body    {
 *            deliveredAt: string (ISO date),
 *            recipientName: string,
 *            recipientPhone?: string,
 *            signature?: string (base64),
 *            photo?: string,              // Proof of delivery photo
 *            gpsLocation?: { lat, lng },
 *            notes?: string,
 *            redelivery?: boolean         // If this was a redelivery attempt
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     task: IPackagingTask,
 *     orderCompleted: boolean,
 *     feedbackRequested: boolean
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

    const allowedRoles = ['delivery', 'admin', 'packaging', 'supervisor'];
    if (!allowedRoles.includes(session.user.role)) {
      return errorResponse('Not authorized to confirm delivery', 403);
    }

    const task = await PackagingTask.findOne({ taskId: params.taskId })
      .populate('order', 'orderNumber client total')
      .populate('document', 'documentNumber');

    if (!task) {
      return errorResponse('Task not found', 404);
    }

    if (task.overallStatus !== 'HANDED_OFF' && task.overallStatus !== 'IN_TRANSIT') {
      return errorResponse(
        `Cannot confirm delivery from status: ${task.overallStatus}`,
        409
      );
    }

    const body = await request.json();
    const userId = session.user.id;

    // Validate required fields
    if (!body.recipientName) {
      return errorResponse('Recipient name is required', 400);
    }

    // Update task
    task.overallStatus = 'DELIVERED';
    task.completedAt = new Date();
    task.deliveryTracking!.actualDelivery = new Date(body.deliveredAt);
    task.deliveryTracking!.deliveryAttempts = (task.deliveryTracking!.deliveryAttempts || 0) + 1;

    // Update handoff confirmation with delivery details
    task.stages.handoff.confirmation = {
      ...task.stages.handoff.confirmation,
      recipientName: body.recipientName,
      timestamp: new Date(body.deliveredAt),
      gpsLocation: body.gpsLocation
    } as any;

    // Add signature if provided
    if (body.signature) {
      (task.stages.handoff.confirmation as any).signature = body.signature;
    }

    // Add photo if provided
    if (body.photo) {
      (task.stages.handoff.confirmation as any).photo = body.photo;
    }

    // Calculate final quality metrics
    task.quality.packingTimeMinutes = Math.round(
      (task.completedAt.getTime() - task.createdAt.getTime()) / 60000
    );

    task.statusHistory.push({
      status: 'DELIVERED',
      changedBy: new Types.ObjectId(userId),
      reason: `Delivered to ${body.recipientName}. ${body.notes || ''}`
    });

    await task.save();

    // Update order
    await Order.findByIdAndUpdate(task.order, {
      status: 'DELIVERED',
      actualDeliveryDate: new Date(body.deliveredAt)
    });

    // Update client stats
    await Client.findByIdAndUpdate(task.order?.client, {
      $inc: { 
        'deliveryHistory.successfulDeliveries': 1,
        totalOrders: 1,
        totalSpent: task.order?.total || 0
      },
      $set: { lastOrderDate: new Date() }
    });

    // Notify client of delivery
    try {
      await fetch(`${process.env.NEXT_PUBLIC_API_URL}/api/messaging/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: task.order?.client,
          template: 'order_delivered',
          variables: {
            orderNumber: task.order?.orderNumber,
            deliveredAt: body.deliveredAt,
            recipientName: body.recipientName
          }
        })
      });
    } catch (err) {
      console.log('Delivery notification failed:', err);
    }

    // Update documents
    try {
      await fetch(`${process.env.NEXT_PUBLIC_API_URL}/api/documents/_packaging-update`, {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          'X-Internal-API-Key': process.env.INTERNAL_API_KEY || ''
        },
        body: JSON.stringify({
          orderId: task.order,
          status: 'DELIVERED',
          deliveredAt: body.deliveredAt,
          recipientName: body.recipientName
        })
      });
    } catch (err) {
      console.log('Documents update failed:', err);
    }

    // Schedule feedback request (24 hours later)
    setTimeout(async () => {
      try {
        await fetch(`${process.env.NEXT_PUBLIC_API_URL}/api/messaging/request-feedback`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clientId: task.order?.client,
            orderNumber: task.order?.orderNumber,
            taskId: task.taskId
          })
        });
      } catch (err) {
        console.log('Feedback request failed:', err);
      }
    }, 24 * 60 * 60 * 1000);

    const populatedTask = await PackagingTask.findById(task._id)
      .populate('order', 'orderNumber client')
      .populate('stages.handoff.handedTo', 'firstName lastName');

    return successResponse({
      task: populatedTask,
      orderCompleted: true,
      deliveryConfirmed: true,
      qualityScore: task.quality.accuracyScore,
      packingTimeMinutes: task.quality.packingTimeMinutes,
      feedbackRequested: true,
      message: 'Delivery confirmed. Client will be asked for feedback in 24 hours.'
    });

  } catch (error: any) {
    console.error('Error confirming delivery:', error);
    return errorResponse(error.message || 'Failed to confirm delivery', 500);
  }
}
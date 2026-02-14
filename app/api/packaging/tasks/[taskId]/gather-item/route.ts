// app/api/packaging/tasks/[taskId]/gather-item/route.ts

/**
 * GATHER ITEM API
 * 
 * POST /api/packaging/tasks/:taskId/gather-item
 * Record item gathered from shelf during preparation
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { PackagingTask } from '@/lib/models/PackagingFlow';
import { Product } from '@/lib/models/PriceList';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   POST /api/packaging/tasks/:taskId/gather-item
 * @desc    Record item gathered from shelf
 * @access  Packing staff (assigned to task)
 * 
 * @body    {
 *            product: string (ObjectId),
 *            sku: string,
 *            quantityGathered: number,
 *            location: string (e.g., "A-12-B"),
 *            binBarcode?: string,
 *            photo?: string
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     gatheredItem: IGatheredItem,
 *     progress: string,
 *     allGathered: boolean
 *   }
 * }
 * 
 * @errors  400 - Stock shortage (creates exception)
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

    // Authorization: Must be assigned to task
    if (task.assignedTo?.toString() !== session.user.id && session.user.role !== 'admin') {
      return errorResponse('Not assigned to this task', 403);
    }

    if (task.stages.preparation.status !== 'IN_PROGRESS') {
      return errorResponse('Preparation not in progress', 409);
    }

    const body = await request.json();
    const userId = session.user.id;

    // Validate product exists and has stock
    const product = await Product.findById(body.product);
    if (!product) {
      return errorResponse('Product not found', 404);
    }

    // Check if already gathered
    const alreadyGathered = task.stages.preparation.itemsGathered.find(
      (i: any) => i.sku === body.sku
    );

    if (alreadyGathered) {
      return errorResponse(
        `Item ${body.sku} already gathered. Update quantity instead.`,
        409
      );
    }

    // Check stock availability
    const availableStock = product.stockQuantity - (product.reservedQuantity || 0);
    
    if (availableStock < body.quantityGathered) {
      // Create stock shortage exception
      const exception = await task.createException(
        'STOCK_SHORTAGE',
        `SKU ${body.sku}: Required ${body.quantityGathered}, available ${availableStock}`,
        'HIGH',
        new Types.ObjectId(userId),
        body.photo ? [body.photo] : undefined
      );

      return errorResponse(
        'STOCK_SHORTAGE',
        400,
        {
          sku: body.sku,
          required: body.quantityGathered,
          available: availableStock,
          exceptionId: exception,
          message: 'Insufficient stock. Supervisor notified to source alternative.'
        }
      );
    }

    // Record gathered item
    const gatheredItem = {
      product: new Types.ObjectId(body.product),
      sku: body.sku,
      name: product.name,
      quantityRequired: body.quantityGathered, // From order
      quantityGathered: body.quantityGathered,
      location: body.location,
      gatheredBy: new Types.ObjectId(userId),
      gatheredAt: new Date(),
      photo: body.photo
    };

    task.stages.preparation.itemsGathered.push(gatheredItem);

    await task.save();

    // Check if all items gathered
    const orderItemCount = task.order?.items?.length || 0;
    const gatheredCount = task.stages.preparation.itemsGathered.length;
    const allGathered = gatheredCount >= orderItemCount;

    return successResponse({
      gatheredItem,
      progress: `${gatheredCount} of ${orderItemCount} items gathered`,
      allGathered,
      canCompletePreparation: allGathered,
      nextStep: allGathered ? 'Call complete-preparation endpoint' : 'Continue gathering items'
    });

  } catch (error: any) {
    console.error('Error recording gathered item:', error);
    return errorResponse(error.message || 'Failed to record item', 500);
  }
}
// app/api/packaging/_internal/invoice-issued/route.ts

/**
 * INTERNAL: Invoice Issued Handler
 * 
 * POST /api/packaging/_internal/invoice-issued
 * Called by Documents module when invoice is issued
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { PackagingTask } from '@/lib/models/PackagingFlow';
import { successResponse, errorResponse } from '@/lib/utils/api-response';

/**
 * @route   POST /api/packaging/_internal/invoice-issued
 * @desc    Update packaging task with invoice details
 * @access  Internal API only
 * 
 * @body    {
 *            orderId: string,
 *            invoiceId: string,
 *            invoiceNumber: string,
 *            total: number
 *          }
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const apiKey = request.headers.get('X-Internal-API-Key');
    if (apiKey !== process.env.INTERNAL_API_KEY) {
      return errorResponse('Unauthorized', 401);
    }

    const body = await request.json();

    // Find task by order
    const task = await PackagingTask.findOne({ 
      order: body.orderId,
      overallStatus: { $nin: ['DELIVERED', 'EXCEPTION'] }
    });

    if (!task) {
      return errorResponse('No active packaging task for this order', 404);
    }

    // Update document reference if not set
    if (!task.document) {
      task.document = body.invoiceId;
    }

    // Update content label with invoice details
    if (task.stages?.labeling?.labels?.content) {
      task.stages.labeling.labels.content.documentNumber = body.invoiceNumber;
      task.stages.labeling.labels.content.totalValue = body.total;
    }

    await task.save();

    return successResponse({
      message: 'Packaging task updated with invoice details',
      taskId: task.taskId
    });

  } catch (error: any) {
    console.error('Error in invoice-issued handler:', error);
    return errorResponse(error.message || 'Handler failed', 500);
  }
}
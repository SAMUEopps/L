// app/api/packaging/tasks/[taskId]/complete-verification/route.ts

/**
 * COMPLETE VERIFICATION API
 * 
 * POST /api/packaging/tasks/:taskId/complete-verification
 * Transitions: VERIFICATION → LABELING
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { PackagingTask } from '@/lib/models/PackagingFlow';
import { DeliveryPoint } from '@/lib/models/PackagingFlow';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   POST /api/packaging/tasks/:taskId/complete-verification
 * @desc    Complete verification and start labeling
 * @access  Packing staff, Supervisors
 * 
 * @body    {
 *            packagingMaterials: {
 *              boxType: string,
 *              weight: number,
 *              dimensions: { length, width, height },
 *              fragile: boolean,
 *              cushioning?: string
 *            },
 *            packagePhoto: string,  // Closed box photo
 *            notes?: string
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     task: IPackagingTask,
 *     labels: {
 *       destination: IDestinationLabel,
 *       content: IContentLabel
 *     },
 *     accuracyScore: number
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
      .populate('order', 'orderNumber client destination items total')
      .populate('document', 'documentNumber');

    if (!task) {
      return errorResponse('Task not found', 404);
    }

    if (task.stages.verification.status !== 'IN_PROGRESS') {
      return errorResponse('Verification not in progress', 409);
    }

    // CRITICAL: Must have all items verified
    if (!task.stages.verification.allItemsVerified) {
      const verified = task.stages.verification.itemChecks.filter((i: any) => !i.mismatch?.detected).length;
      const total = task.order?.items?.length || 0;
      return errorResponse(
        `Cannot complete: Only ${verified} of ${total} items verified`,
        400,
        { verified, total, missing: total - verified }
      );
    }

    const body = await request.json();
    const userId = session.user.id;

    // Complete verification stage
    task.stages.verification.status = 'COMPLETED';
    task.stages.verification.completedAt = new Date();
    task.stages.verification.durationMinutes = Math.round(
      (task.stages.verification.completedAt.getTime() - task.stages.verification.startedAt!.getTime()) / 60000
    );
    task.stages.verification.packagingMaterials = body.packagingMaterials;
    task.stages.verification.packagePhoto = body.packagePhoto;

    // Calculate quality metrics
    const mismatches = task.stages.verification.itemChecks.filter((i: any) => i.mismatch?.detected).length;
    const totalChecks = task.stages.verification.itemChecks.length;
    
    task.quality.mismatchesCount = mismatches;
    task.quality.accuracyScore = Math.round(((totalChecks - mismatches) / totalChecks) * 100);
    task.quality.preparationTimeMinutes = task.stages.preparation.durationMinutes;
    task.quality.verificationTimeMinutes = task.stages.verification.durationMinutes;

    // Start labeling stage
    task.stages.labeling.status = 'IN_PROGRESS';
    task.stages.labeling.startedAt = new Date();
    task.overallStatus = 'LABELING';

    // Generate labels
    const trackingNumber = await generateTrackingNumber();
    
    // Get delivery point details
    const deliveryPoint = await DeliveryPoint.findOne({
      client: task.order?.client,
      isDefault: true
    }) || await DeliveryPoint.findOne({ client: task.order?.client });

    task.stages.labeling.labels.destination = {
      printed: false,
      barcode: trackingNumber,
      destination: {
        name: deliveryPoint?.name || task.order?.destination?.name || 'Default Location',
        address: deliveryPoint?.address?.street || task.order?.destination?.address || '',
        contactPhone: deliveryPoint?.contact?.phone || task.order?.destination?.contactPhone || '',
        contactName: deliveryPoint?.contact?.name,
        deliveryInstructions: deliveryPoint?.specialInstructions || task.order?.destination?.instructions
      },
      scannedConfirmation: false
    } as any;

    task.stages.labeling.labels.content = {
      orderNumber: task.order?.orderNumber,
      documentNumber: task.document?.documentNumber,
      itemCount: task.order?.items?.length || 0,
      totalValue: task.document?.total || task.order?.total || 0,
      fragileWarnings: body.packagingMaterials.fragile ? 1 : 0,
      specialInstructions: deliveryPoint?.access?.accessNotes ? [deliveryPoint.access.accessNotes] : []
    } as any;

    task.statusHistory.push({
      status: 'LABELING',
      changedBy: new Types.ObjectId(userId),
      reason: 'Verification complete. Labels generated.'
    });

    await task.save();

    // Log quality metrics
    console.log(`[Quality] Task ${params.taskId}: ${task.quality.accuracyScore}% accuracy`);

    const populatedTask = await PackagingTask.findById(task._id)
      .populate('order', 'orderNumber client');

    return successResponse({
      task: populatedTask,
      labels: {
        destination: {
          barcode: trackingNumber,
          destination: task.stages.labeling.labels.destination.destination,
          printReady: true
        },
        content: task.stages.labeling.labels.content
      },
      accuracyScore: task.quality.accuracyScore,
      nextStep: 'Print labels, then call scan-label endpoint before affixing'
    });

  } catch (error: any) {
    console.error('Error completing verification:', error);
    return errorResponse(error.message || 'Failed to complete verification', 500);
  }
}

async function generateTrackingNumber(): Promise<string> {
  const year = new Date().getFullYear();
  const count = await PackagingTask.countDocuments();
  return `TRK-${year}-${String(count + 1).padStart(6, '0')}`;
}
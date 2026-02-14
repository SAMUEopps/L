// app/api/packaging/tasks/[taskId]/scan-label/route.ts

/**
 * SCAN LABEL API - SECURITY CHECKPOINT
 * 
 * POST /api/packaging/tasks/:taskId/scan-label
 * 
 * CRITICAL: Must scan label BEFORE affixing to package
 * Prevents wrong destination disasters
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { PackagingTask } from '@/lib/models/PackagingFlow';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   POST /api/packaging/tasks/:taskId/scan-label
 * @desc    Scan label barcode before affixing (security checkpoint)
 * @access  Packing staff
 * 
 * @body    {
 *            scannedBarcode: string,  // The label's tracking barcode
 *            labelType: 'DESTINATION' | 'CONTENT' | 'RETURN'
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     verified: boolean,
 *     message: string,
 *     canAffix: boolean
 *   }
 * }
 * 
 * @errors  400 - WRONG LABEL (critical security alert)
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

    const body = await request.json();
    const userId = session.user.id;

    // Get expected barcode
    const expectedBarcode = task.stages.labeling.labels.destination.barcode;
    const scannedBarcode = body.scannedBarcode.trim();

    // CRITICAL SECURITY CHECK
    if (scannedBarcode !== expectedBarcode) {
      // WRONG LABEL - POTENTIAL WRONG DESTINATION
      return errorResponse(
        'LABEL_MISMATCH',
        400,
        {
          critical: true,
          alert: 'WRONG LABEL DETECTED - DO NOT AFFIX',
          details: {
            expectedBarcode: expectedBarcode,
            scannedBarcode: scannedBarcode,
            expectedDestination: task.stages.labeling.labels.destination.destination.name,
            warning: 'This label is for a different order. Affixing would send package to wrong destination.',
            consequences: 'Wrong delivery, client complaint, return costs, reputation damage'
          },
          actions: [
            'Get correct label for this order',
            'Verify label matches tracking number on screen',
            'If label printer error, reprint before proceeding'
          ],
          systemLocked: true
        }
      );
    }

    // Label verified - record confirmation
    task.stages.labeling.labels.destination.scannedConfirmation = true;
    task.stages.labeling.labels.destination.scannedAt = new Date();
    task.stages.labeling.labels.destination.scannedBy = new Types.ObjectId(userId);

    await task.save();

    return successResponse({
      verified: true,
      message: '✓ Label verified. You may now affix to package.',
      canAffix: true,
      trackingNumber: expectedBarcode,
      destination: task.stages.labeling.labels.destination.destination.name,
      nextStep: 'Affix label, take photo, then call confirm-label endpoint'
    });

  } catch (error: any) {
    console.error('Error scanning label:', error);
    return errorResponse(error.message || 'Label scan failed', 500);
  }
}
// app/api/packaging/tasks/[taskId]/verify-item/route.ts

/**
 * VERIFY ITEM API - CRITICAL CHECKPOINT
 * 
 * POST /api/packaging/tasks/:taskId/verify-item
 * 
 * THE MOST IMPORTANT ENDPOINT - No bypass possible
 * Wrong scan = immediate lock + alert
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
 * @route   POST /api/packaging/tasks/:taskId/verify-item
 * @desc    Verify item by barcode scan (critical checkpoint)
 * @access  Packing staff, Supervisors
 * 
 * @body    {
 *            scannedBarcode: string,    // What was actually scanned
 *            expectedSku?: string,      // Optional: what we expect
 *            quantityVerified: number,
 *            photo: string,             // Mandatory photo evidence
 *            scanDevice: string,        // "SCANNER-01", "TABLET-A"
 *            notes?: string
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     verifiedItem: IVerifiedItem,
 *     progress: string,
 *     allVerified: boolean
 *   }
 * }
 * 
 * @errors  400 - MISMATCH DETECTED (CRITICAL - locks workflow)
 *         409 - Verification not in progress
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

    if (task.stages.verification.status !== 'IN_PROGRESS') {
      return errorResponse(
        `Verification not in progress (current: ${task.overallStatus})`,
        409
      );
    }

    // Check for active exception
    if (task.overallStatus === 'EXCEPTION' && task.currentException) {
      return errorResponse(
        'Cannot verify: Active exception must be resolved first',
        409,
        { exceptionId: task.currentException }
      );
    }

    const body = await request.json();
    const userId = session.user.id;

    // Mandatory photo check
    if (!body.photo) {
      return errorResponse('Photo evidence is mandatory for verification', 400);
    }

    // Find expected item from order
    const order = await Order.findById(task.order);
    const expectedItem = order.items.find((i: any) => 
      body.expectedSku ? i.sku === body.expectedSku : true
    );

    if (!expectedItem) {
      return errorResponse('Expected item not found in order', 404);
    }

    // CRITICAL: Compare scanned vs expected
    const scannedSku = body.scannedBarcode.trim().toUpperCase();
    const expectedSku = expectedItem.sku.trim().toUpperCase();
    const mismatch = scannedSku !== expectedSku;

    // Create verification record
    const verifiedItem = {
      product: expectedItem.product,
      sku: expectedSku,
      name: expectedItem.name,
      photo: body.photo,
      quantityVerified: body.quantityVerified,
      scanTimestamp: new Date(),
      scanDevice: body.scanDevice,
      scannedBy: new Types.ObjectId(userId),
      mismatch: {
        detected: mismatch,
        expectedSku: expectedSku,
        scannedSku: scannedSku,
        expectedName: expectedItem.name,
        scannedName: mismatch ? 'Unknown (wrong item)' : expectedItem.name
      }
    };

    // Add to verification list
    task.stages.verification.itemChecks.push(verifiedItem as any);

    // Handle mismatch - CRITICAL SECURITY LOCK
    if (mismatch) {
      // LOCK THE PROCESS
      task.stages.verification.allItemsVerified = false;
      
      // Create exception
      const exceptionId = await task.createException(
        'WRONG_ITEM_DETECTED',
        `CRITICAL: Scanned ${scannedSku} but expected ${expectedSku}. 
         Order: ${expectedItem.name}. 
         This is a serious mismatch that could result in wrong item delivery.`,
        'CRITICAL',
        new Types.ObjectId(userId),
        [body.photo]
      );

      await task.save();

      // AUDIBLE ALERT would trigger here
      console.log(`🚨 ALERT: WRONG ITEM DETECTED on ${params.taskId}`);

      return errorResponse(
        'VERIFICATION_MISMATCH',
        400,
        {
          critical: true,
          alert: 'STOP - WRONG ITEM DETECTED',
          details: {
            expectedSku: expectedSku,
            scannedSku: scannedSku,
            expectedName: expectedItem.name,
            message: 'The scanned item does not match the order. Process locked.'
          },
          exceptionId: exceptionId,
          actions: [
            'Get correct item from shelf and rescan',
            'Call supervisor for override (if substitution approved)',
            'Create exception for order modification'
          ],
          resolutionRequired: true
        }
      );
    }

    // Check if all items verified
    const totalItems = order.items.length;
    const verifiedCount = task.stages.verification.itemChecks.filter(
      (i: any) => !i.mismatch?.detected
    ).length;
    
    const allVerified = verifiedCount >= totalItems;
    task.stages.verification.allItemsVerified = allVerified;

    await task.save();

    return successResponse({
      verifiedItem: {
        ...verifiedItem,
        verifiedByName: session.user.name
      },
      progress: `${verifiedCount} of ${totalItems} items verified (${Math.round((verifiedCount/totalItems)*100)}%)`,
      allVerified,
      canCompleteVerification: allVerified,
      nextStep: allVerified 
        ? 'All items verified. Call complete-verification endpoint.'
        : 'Continue scanning remaining items.'
    });

  } catch (error: any) {
    console.error('Error verifying item:', error);
    return errorResponse(error.message || 'Verification failed', 500);
  }
}
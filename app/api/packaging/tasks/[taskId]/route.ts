// app/api/packaging/tasks/[taskId]/route.ts

/**
 * SINGLE PACKAGING TASK API
 * 
 * GET /api/packaging/tasks/:taskId - Get task details
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { PackagingTask } from '@/lib/models/PackagingFlow';
import { successResponse, errorResponse } from '@/lib/utils/api-response';

/**
 * @route   GET /api/packaging/tasks/:taskId
 * @desc    Get detailed packaging task information
 * @access  Packing staff, Supervisors, Admin
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     task: IPackagingTask,
 *     actions: string[], // Available actions based on current stage
 *     alerts: string[]   // Any warnings or issues
 *   }
 * }
 */
export async function GET(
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
      .populate('order', 'orderNumber client total items destination status')
      .populate('document', 'documentNumber type status total')
      .populate('assignedTo', 'firstName lastName email phone')
      .populate('supervisedBy', 'firstName lastName')
      .populate('stages.preparation.itemsGathered.gatheredBy', 'firstName lastName')
      .populate('stages.verification.itemChecks.scannedBy', 'firstName lastName')
      .populate('stages.verification.verifiedBy', 'firstName lastName')
      .populate('stages.handoff.handedTo', 'firstName lastName')
      .populate('exceptions.detectedBy', 'firstName lastName')
      .populate('exceptions.resolution.resolvedBy', 'firstName lastName')
      .populate('createdBy', 'firstName lastName');

    if (!task) {
      return errorResponse('Packaging task not found', 404);
    }

    // Determine available actions
    const actions: string[] = [];
    const alerts: string[] = [];

    switch (task.overallStatus) {
      case 'QUEUED':
        actions.push('start_preparation');
        break;
      case 'PREPARING':
        actions.push('record_gathered_item', 'complete_preparation');
        if (task.stages.preparation.itemsGathered.length === 0) {
          alerts.push('No items gathered yet');
        }
        break;
      case 'VERIFYING':
        actions.push('verify_item');
        if (!task.stages.verification.allItemsVerified) {
          const remaining = (task.order?.items?.length || 0) - task.stages.verification.itemChecks.length;
          alerts.push(`${remaining} items still need verification`);
        }
        actions.push('complete_verification');
        break;
      case 'LABELING':
        actions.push('scan_label', 'confirm_label');
        if (!task.stages.labeling.labels.destination.scannedConfirmation) {
          alerts.push('Label must be scanned before affixing');
        }
        break;
      case 'READY':
        actions.push('handoff');
        break;
      case 'HANDED_OFF':
        actions.push('confirm_delivery');
        break;
      case 'EXCEPTION':
        actions.push('resolve_exception');
        alerts.push(`Exception: ${task.exceptions[task.exceptions.length - 1]?.description}`);
        break;
    }

    // Check deadline
    if (new Date() > task.deadline && !['DELIVERED', 'EXCEPTION'].includes(task.overallStatus)) {
      alerts.push('OVERDUE: Past delivery deadline');
    }

    // Format response
    const formattedTask = {
      ...task.toObject(),
      isOverdue: new Date() > task.deadline && !['DELIVERED', 'EXCEPTION'].includes(task.overallStatus),
      minutesUntilDeadline: Math.ceil((task.deadline.getTime() - Date.now()) / 60000),
      currentStage: getCurrentStage(task),
      progressPercent: calculateProgress(task),
      verificationProgress: {
        verified: task.stages.verification.itemChecks.length,
        total: task.order?.items?.length || 0,
        percentage: task.order?.items?.length > 0 
          ? Math.round((task.stages.verification.itemChecks.length / task.order.items.length) * 100)
          : 0
      }
    };

    return successResponse({
      task: formattedTask,
      actions,
      alerts,
      canEdit: ['QUEUED', 'PREPARING', 'VERIFYING', 'LABELING', 'READY'].includes(task.overallStatus)
    });

  } catch (error: any) {
    console.error('Error fetching packaging task:', error);
    return errorResponse(error.message || 'Failed to fetch task', 500);
  }
}

function getCurrentStage(task: any): string {
  const stages = ['preparation', 'verification', 'labeling', 'handoff'] as const;
  for (const stage of stages) {
    if (task.stages?.[stage]?.status !== 'COMPLETED') {
      return stage;
    }
  }
  return 'completed';
}

function calculateProgress(task: any): number {
  const weights = { preparation: 25, verification: 40, labeling: 20, handoff: 15 };
  let completed = 0;
  
  for (const [stage, weight] of Object.entries(weights)) {
    if (task.stages?.[stage]?.status === 'COMPLETED') {
      completed += weight;
    }
  }
  
  return completed;
}
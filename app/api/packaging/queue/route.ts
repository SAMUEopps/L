// app/api/packaging/queue/route.ts

/**
 * PACKAGING QUEUE API
 * 
 * GET /api/packaging/queue
 * Real-time packing queue for dashboard
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { PackagingTask } from '@/lib/models/PackagingFlow';
import { successResponse, errorResponse } from '@/lib/utils/api-response';

/**
 * @route   GET /api/packaging/queue
 * @desc    Get real-time packaging queue
 * @access  Packing staff, Supervisors, Dashboard
 * 
 * @query   {
 *            station?: string,
 *            priority?: 'URGENT' | 'HIGH' | 'NORMAL',
 *            status?: string
 *          }
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { searchParams } = new URL(request.url);
    
    const query: any = {
      overallStatus: { $in: ['QUEUED', 'PREPARING', 'VERIFYING', 'LABELING', 'READY', 'EXCEPTION'] }
    };

    if (searchParams.get('station')) {
      query['stages.preparation.location'] = searchParams.get('station');
    }

    if (searchParams.get('priority')) {
      query.priority = searchParams.get('priority');
    }

    if (searchParams.get('status')) {
      query.overallStatus = searchParams.get('status');
    }

    const tasks = await PackagingTask.find(query)
      .populate('order', 'orderNumber client total items')
      .populate('assignedTo', 'firstName lastName')
      .sort({ priority: -1, deadline: 1, createdAt: 1 })
      .limit(50)
      .lean();

    // Calculate queue metrics
    const metrics = {
      totalInQueue: tasks.length,
      urgent: tasks.filter((t: any) => t.priority === 'URGENT').length,
      high: tasks.filter((t: any) => t.priority === 'HIGH').length,
      normal: tasks.filter((t: any) => t.priority === 'NORMAL').length,
      exceptions: tasks.filter((t: any) => t.overallStatus === 'EXCEPTION').length,
      overdue: tasks.filter((t: any) => new Date() > new Date(t.deadline)).length,
      byStage: {
        queued: tasks.filter((t: any) => t.overallStatus === 'QUEUED').length,
        preparing: tasks.filter((t: any) => t.overallStatus === 'PREPARING').length,
        verifying: tasks.filter((t: any) => t.overallStatus === 'VERIFYING').length,
        labeling: tasks.filter((t: any) => t.overallStatus === 'LABELING').length,
        ready: tasks.filter((t: any) => t.overallStatus === 'READY').length
      }
    };

    // Add computed fields
    const formattedTasks = tasks.map((task: any) => ({
      ...task,
      isOverdue: new Date() > new Date(task.deadline),
      minutesUntilDeadline: Math.ceil((new Date(task.deadline).getTime() - Date.now()) / 60000),
      currentStage: getCurrentStage(task),
      progressPercent: calculateProgress(task)
    }));

    return successResponse({
      tasks: formattedTasks,
      metrics,
      lastUpdated: new Date().toISOString()
    });

  } catch (error: any) {
    console.error('Error fetching queue:', error);
    return errorResponse(error.message || 'Failed to fetch queue', 500);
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
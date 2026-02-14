// app/api/packaging/exceptions/route.ts

/**
 * EXCEPTIONS DASHBOARD API
 * 
 * GET /api/packaging/exceptions
 * List all exceptions requiring attention
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { PackagingTask } from '@/lib/models/PackagingFlow';
import { successResponse, errorResponse } from '@/lib/utils/api-response';

/**
 * @route   GET /api/packaging/exceptions
 * @desc    Get all packaging exceptions with filtering
 * @access  Supervisors, Managers, Admin
 * 
 * @query   {
 *            status?: 'OPEN' | 'RESOLVED' | 'ESCALATED',
 *            severity?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL',
 *            type?: string,
 *            detectedBy?: string (ObjectId),
 *            from?: string (ISO date),
 *            to?: string (ISO date),
 *            page?: number,
 *            limit?: number
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     exceptions: Array<{
 *       exception: IPackagingException,
 *       task: { taskId, orderNumber, client },
 *       timeOpen: number // minutes
 *     }>,
 *     summary: {
 *       totalOpen: number,
 *       critical: number,
 *       avgResolutionTime: number
 *     }
 *   }
 * }
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    if (!['supervisor', 'manager', 'admin', 'packaging'].includes(session.user.role)) {
      return errorResponse('Not authorized to view exceptions', 403);
    }

    const { searchParams } = new URL(request.url);

    // Build match stage for aggregation
    const matchStage: any = {};

    if (searchParams.get('status')) {
      matchStage['exceptions.resolution.status'] = searchParams.get('status');
    } else {
      // Default to open exceptions
      matchStage['exceptions.resolution.status'] = 'OPEN';
    }

    if (searchParams.get('severity')) {
      matchStage['exceptions.severity'] = searchParams.get('severity');
    }

    if (searchParams.get('type')) {
      matchStage['exceptions.exceptionType'] = searchParams.get('type');
    }

    // Date range for detection
    const dateMatch: any = {};
    if (searchParams.get('from')) {
      dateMatch.$gte = new Date(searchParams.get('from')!);
    }
    if (searchParams.get('to')) {
      dateMatch.$lte = new Date(searchParams.get('to')!);
    }
    if (Object.keys(dateMatch).length > 0) {
      matchStage['exceptions.detectedAt'] = dateMatch;
    }

    // Pagination
    const page = parseInt(searchParams.get('page') || '1');
    const limit = parseInt(searchParams.get('limit') || '20');

    // Aggregate to unwind exceptions and get task details
    const tasksWithExceptions = await PackagingTask.aggregate([
      { $match: { 'exceptions.0': { $exists: true } } },
      { $unwind: '$exceptions' },
      { $match: matchStage },
      { $sort: { 'exceptions.severity': -1, 'exceptions.detectedAt': -1 } },
      { $skip: (page - 1) * limit },
      { $limit: limit },
      {
        $lookup: {
          from: 'orders',
          localField: 'order',
          foreignField: '_id',
          as: 'orderInfo'
        }
      },
      {
        $lookup: {
          from: 'clients',
          localField: 'orderInfo.client',
          foreignField: '_id',
          as: 'clientInfo'
        }
      },
      {
        $lookup: {
          from: 'staff',
          localField: 'exceptions.detectedBy',
          foreignField: '_id',
          as: 'detectedByInfo'
        }
      }
    ]);

    // Format response
    const formattedExceptions = tasksWithExceptions.map((item: any) => ({
      exception: {
        ...item.exceptions,
        detectedByName: item.detectedByInfo?.[0] 
          ? `${item.detectedByInfo[0].firstName} ${item.detectedByInfo[0].lastName}`
          : 'Unknown'
      },
      task: {
        _id: item._id,
        taskId: item.taskId,
        orderNumber: item.orderInfo?.[0]?.orderNumber,
        clientName: item.clientInfo?.[0]?.name,
        overallStatus: item.overallStatus,
        priority: item.priority
      },
      context: {
        stage: item.exceptions.stage,
        currentTaskStage: getCurrentStage(item),
        timeOpen: Math.round((Date.now() - new Date(item.exceptions.detectedAt).getTime()) / 60000)
      }
    }));

    // Get summary stats
    const summary = await PackagingTask.aggregate([
      { $match: { 'exceptions.0': { $exists: true } } },
      { $unwind: '$exceptions' },
      {
        $group: {
          _id: null,
          totalOpen: {
            $sum: { $cond: [{ $eq: ['$exceptions.resolution.status', 'OPEN'] }, 1, 0] }
          },
          totalResolved: {
            $sum: { $cond: [{ $eq: ['$exceptions.resolution.status', 'RESOLVED'] }, 1, 0] }
          },
          critical: {
            $sum: { $cond: [{ $eq: ['$exceptions.severity', 'CRITICAL'] }, 1, 0] }
          },
          high: {
            $sum: { $cond: [{ $eq: ['$exceptions.severity', 'HIGH'] }, 1, 0] }
          }
        }
      }
    ]);

    // Calculate average resolution time for resolved exceptions
    const resolutionTimes = await PackagingTask.aggregate([
      { $match: { 'exceptions.resolution.status': 'RESOLVED' } },
      { $unwind: '$exceptions' },
      {
        $match: { 'exceptions.resolution.status': 'RESOLVED' }
      },
      {
        $project: {
          resolutionTime: {
            $divide: [
              { $subtract: ['$exceptions.resolution.resolvedAt', '$exceptions.detectedAt'] },
              60000 // Convert to minutes
            ]
          }
        }
      },
      {
        $group: {
          _id: null,
          avgResolutionTime: { $avg: '$resolutionTime' }
        }
      }
    ]);

    return successResponse({
      exceptions: formattedExceptions,
      summary: {
        totalOpen: summary[0]?.totalOpen || 0,
        totalResolved: summary[0]?.totalResolved || 0,
        critical: summary[0]?.critical || 0,
        high: summary[0]?.high || 0,
        avgResolutionTimeMinutes: Math.round(resolutionTimes[0]?.avgResolutionTime || 0)
      },
      pagination: {
        page,
        limit,
        total: await PackagingTask.countDocuments({ 'exceptions.resolution.status': matchStage['exceptions.resolution.status'] }),
        pages: Math.ceil(await PackagingTask.countDocuments({ 'exceptions.resolution.status': matchStage['exceptions.resolution.status'] }) / limit)
      }
    });

  } catch (error: any) {
    console.error('Error fetching exceptions:', error);
    return errorResponse(error.message || 'Failed to fetch exceptions', 500);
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
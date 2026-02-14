// app/api/packaging/tasks/route.ts

/**
 * PACKAGING TASKS API
 * 
 * GET  /api/packaging/tasks - List packaging tasks with filters
 * POST /api/packaging/tasks - Create new packaging task (internal/orders)
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { PackagingTask, IPackagingTask } from '@/lib/models/PackagingFlow';
import { Order } from '@/lib/models/Order';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

// ============================================================================
// GET /api/packaging/tasks - List packaging tasks
// ============================================================================

/**
 * @route   GET /api/packaging/tasks
 * @desc    Get packaging tasks with role-based filtering
 * @access  Packing staff, Supervisors, Admin
 * 
 * @query   {
 *            status?: 'QUEUED' | 'PREPARING' | 'VERIFYING' | 'LABELING' | 
 *                    'READY' | 'HANDED_OFF' | 'IN_TRANSIT' | 'DELIVERED' | 'EXCEPTION',
 *            assignedTo?: string (ObjectId),
 *            station?: string (PACK-01),
 *            priority?: 'NORMAL' | 'HIGH' | 'URGENT',
 *            overdue?: 'true' | 'false',
 *            exceptions?: 'true' | 'false',
 *            page?: number (default: 1),
 *            limit?: number (default: 20)
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     tasks: IPackagingTask[],
 *     summary: {
 *       total: number,
 *       byStatus: Record<string, number>,
 *       urgent: number,
 *       exceptions: number
 *     },
 *     pagination: {...}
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

    const { searchParams } = new URL(request.url);
    
    // Build query
    const query: any = {};
    
    // Role-based filtering
    const userRole = session.user.role;
    const userId = session.user.id;
    
    if (userRole === 'packaging') {
      // Packers see: their tasks, unassigned queued tasks, or station tasks
      query.$or = [
        { assignedTo: new Types.ObjectId(userId) },
        { overallStatus: 'QUEUED', assignedTo: { $exists: false } },
        { 'stages.preparation.location': searchParams.get('station'), overallStatus: 'PREPARING' }
      ];
    } else if (userRole === 'supervisor' || userRole === 'manager') {
      // Supervisors see all, but can filter
      if (searchParams.get('assignedTo') === 'me') {
        query.supervisedBy = new Types.ObjectId(userId);
      }
    }
    // Admin sees all

    // Apply filters
    if (searchParams.get('status')) {
      query.overallStatus = searchParams.get('status');
    }
    
    if (searchParams.get('assignedTo') && searchParams.get('assignedTo') !== 'me') {
      query.assignedTo = new Types.ObjectId(searchParams.get('assignedTo')!);
    }
    
    if (searchParams.get('station')) {
      query['stages.preparation.location'] = searchParams.get('station');
    }
    
    if (searchParams.get('priority')) {
      query.priority = searchParams.get('priority');
    }

    // Overdue filter
    if (searchParams.get('overdue') === 'true') {
      query.deadline = { $lt: new Date() };
      query.overallStatus = { $nin: ['DELIVERED', 'EXCEPTION'] };
    }

    // Exceptions filter
    if (searchParams.get('exceptions') === 'true') {
      query.overallStatus = 'EXCEPTION';
    }

    // Pagination
    const page = parseInt(searchParams.get('page') || '1');
    const limit = parseInt(searchParams.get('limit') || '20');
    const skip = (page - 1) * limit;

    // Execute query
    const [tasks, total] = await Promise.all([
      PackagingTask.find(query)
        .populate('order', 'orderNumber client total items status')
        .populate('document', 'documentNumber type status')
        .populate('assignedTo', 'firstName lastName')
        .populate('supervisedBy', 'firstName lastName')
        .populate('stages.preparation.itemsGathered.gatheredBy', 'firstName lastName')
        .populate('stages.verification.itemChecks.scannedBy', 'firstName lastName')
        .sort({ priority: -1, deadline: 1, createdAt: 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      PackagingTask.countDocuments(query)
    ]);

    // Calculate summary
    const statusCounts = await PackagingTask.aggregate([
      { $match: {} },
      { $group: { _id: '$overallStatus', count: { $sum: 1 } } }
    ]);

    const summary = {
      total,
      byStatus: statusCounts.reduce((acc: any, curr: any) => {
        acc[curr._id] = curr.count;
        return acc;
      }, {}),
      urgent: tasks.filter((t: any) => t.priority === 'URGENT').length,
      exceptions: tasks.filter((t: any) => t.overallStatus === 'EXCEPTION').length,
      overdue: tasks.filter((t: any) => new Date() > new Date(t.deadline) && 
        !['DELIVERED', 'EXCEPTION'].includes(t.overallStatus)).length
    };

    // Add computed fields
    const formattedTasks = tasks.map((task: any) => ({
      ...task,
      isOverdue: new Date() > new Date(task.deadline) && 
        !['DELIVERED', 'EXCEPTION'].includes(task.overallStatus),
      minutesUntilDeadline: Math.ceil((new Date(task.deadline).getTime() - Date.now()) / 60000),
      currentStage: getCurrentStage(task),
      progressPercent: calculateProgress(task),
      verificationProgress: task.stages?.verification?.itemChecks ? {
        verified: task.stages.verification.itemChecks.length,
        total: task.order?.items?.length || 0,
        percentage: task.order?.items?.length > 0 
          ? Math.round((task.stages.verification.itemChecks.length / task.order.items.length) * 100)
          : 0
      } : null
    }));

    return successResponse({
      tasks: formattedTasks,
      summary,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });

  } catch (error: any) {
    console.error('Error fetching packaging tasks:', error);
    return errorResponse(error.message || 'Failed to fetch tasks', 500);
  }
}

// ============================================================================
// POST /api/packaging/tasks - Create packaging task
// ============================================================================

/**
 * @route   POST /api/packaging/tasks
 * @desc    Create packaging task from confirmed order (internal/orders)
 * @access  Internal API, Orders module, Admin
 * 
 * @headers X-Internal-API-Key (for internal calls)
 * 
 * @body    {
 *            order: string (ObjectId),
 *            document: string (ObjectId),
 *            priority?: 'NORMAL' | 'HIGH' | 'URGENT',
 *            deadline?: string (ISO date),
 *            createdBy: string (ObjectId)
 *          }
 * 
 * @response 201 {
 *   success: true,
 *   data: {
 *     task: IPackagingTask,
 *     queuePosition: number,
 *     estimatedDuration: string
 *   }
 * }
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    // Check if internal API call or authenticated admin
    const apiKey = request.headers.get('X-Internal-API-Key');
    const session = await getServerSession(authOptions);
    
    const isInternal = apiKey === process.env.INTERNAL_API_KEY;
    const isAdmin = session?.user?.role === 'admin';
    
    if (!isInternal && !isAdmin) {
      return errorResponse('Unauthorized', 401);
    }

    const body = await request.json();

    // Validate required fields
    if (!body.order || !body.document) {
      return errorResponse('Order ID and Document ID are required', 400);
    }

    // Check if task already exists for this order
    const existing = await PackagingTask.findOne({ 
      order: new Types.ObjectId(body.order),
      overallStatus: { $nin: ['DELIVERED', 'EXCEPTION'] }
    });
    
    if (existing) {
      return errorResponse(
        `Packaging task already exists for this order: ${existing.taskId}`,
        409,
        { existingTaskId: existing.taskId }
      );
    }

    // Get order details for priority calculation
    const order = await Order.findById(body.order);
    if (!order) {
      return errorResponse('Order not found', 404);
    }

    if (order.status !== 'CONFIRMED') {
      return errorResponse(
        `Order must be CONFIRMED to create packaging task (current: ${order.status})`,
        400
      );
    }

    // Calculate priority and deadline if not provided
    let priority = body.priority || 'NORMAL';
    let deadline = body.deadline ? new Date(body.deadline) : null;

    if (!deadline) {
      // Default: 48 hours from now, or based on promised delivery
      deadline = order.promisedDeliveryDate || new Date(Date.now() + 48 * 60 * 60 * 1000);
    }

    // Auto-upgrade priority based on deadline
    const hoursUntilDeadline = (deadline.getTime() - Date.now()) / (1000 * 60 * 60);
    if (hoursUntilDeadline < 24 && priority !== 'URGENT') {
      priority = 'URGENT';
    } else if (order.total > 100000 && priority === 'NORMAL') {
      priority = 'HIGH';
    }

    // Generate task ID
    const taskId = await PackagingTask.generateTaskId();

    // Create task
    const task = new PackagingTask({
      taskId,
      order: new Types.ObjectId(body.order),
      document: new Types.ObjectId(body.document),
      priority,
      scheduledFor: new Date(),
      deadline,
      stages: {
        preparation: {
          status: 'PENDING',
          itemsGathered: []
        },
        verification: {
          status: 'PENDING',
          itemChecks: [],
          allItemsVerified: false,
          packagingMaterials: {}
        },
        labeling: {
          status: 'PENDING',
          labels: {
            destination: { printed: false, scannedConfirmation: false },
            content: { itemCount: order.items.length }
          }
        },
        handoff: {
          status: 'PENDING',
          handoffMethod: 'INTERNAL_DRIVER'
        }
      },
      quality: {
        accuracyScore: 100,
        mismatchesCount: 0
      },
      overallStatus: 'QUEUED',
      statusHistory: [{
        status: 'QUEUED',
        changedBy: new Types.ObjectId(body.createdBy || session?.user?.id),
        reason: 'Task created from confirmed order'
      }],
      createdBy: new Types.ObjectId(body.createdBy || session?.user?.id)
    });

    await task.save();

    // Update order status
    await Order.findByIdAndUpdate(body.order, { status: 'PACKING' });

    // Calculate queue position
    const queuePosition = await PackagingTask.countDocuments({
      overallStatus: 'QUEUED',
      priority: { $gte: priority },
      createdAt: { $lt: task.createdAt }
    });

    // Populate for response
    const populatedTask = await PackagingTask.findById(task._id)
      .populate('order', 'orderNumber client total items')
      .populate('document', 'documentNumber');

    // Notify dashboard (real-time update)
    try {
      await fetch(`${process.env.NEXT_PUBLIC_API_URL}/api/dashboard/notify`, {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          'X-Internal-API-Key': process.env.INTERNAL_API_KEY || ''
        },
        body: JSON.stringify({
          type: 'PACKAGING_TASK_CREATED',
          taskId: task.taskId,
          priority: task.priority,
          queuePosition
        })
      });
    } catch (err) {
      console.log('Dashboard notification failed (non-critical):', err);
    }

    return successResponse({
      task: populatedTask,
      queuePosition: queuePosition + 1,
      estimatedDuration: '30-45 minutes',
      message: `Packaging task ${taskId} created successfully`
    }, 201);

  } catch (error: any) {
    console.error('Error creating packaging task:', error);
    return errorResponse(error.message || 'Failed to create task', 500);
  }
}

// Helper functions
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
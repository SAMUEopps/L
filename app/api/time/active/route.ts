// app/api/time/active/route.ts

/**
 * ACTIVE TASKS API
 * 
 * GET /api/time/active
 * Get currently active tasks (real-time status)
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { ActiveTask, TimeRecord } from '@/lib/models/TimeRecord';
import { Types } from 'mongoose';

const successResponse = (data: any) => 
  NextResponse.json({ success: true, data });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   GET /api/time/active
 * @desc    Get all currently active tasks
 * @access  Admin (all), Manager (team), Staff (own)
 * 
 * Query Parameters:
 * - staff: Filter by specific staff ID
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { searchParams } = new URL(request.url);
    const userRole = session.user.role;
    const userId = session.user.id;

    // Build query
    const query: any = {};

    // Role-based filtering
    if (userRole === 'staff') {
      query.staff = new Types.ObjectId(userId);
    } else if (userRole === 'manager' && searchParams.get('staff')) {
      query.staff = new Types.ObjectId(searchParams.get('staff')!);
    } else if (searchParams.get('staff')) {
      // Admin or specific staff filter
      query.staff = new Types.ObjectId(searchParams.get('staff')!);
    }

    const activeTasks = await ActiveTask.find(query)
      .populate('staff', 'firstName lastName role')
      .populate('context.clientId', 'name')
      .sort({ startedAt: -1 })
      .lean();

    const now = new Date();
    
    const formattedTasks = activeTasks.map(task => {
      const elapsedMinutes = Math.round(
        (now.getTime() - new Date(task.startedAt).getTime()) / 60000
      );
      
      const estimatedCompletion = task.estimatedCompletion ? 
        new Date(task.estimatedCompletion) : null;
      
      const timeRemaining = estimatedCompletion ? 
        Math.round((estimatedCompletion.getTime() - now.getTime()) / 60000) :
        null;

      // Determine status
      let status = 'ON_TRACK';
      if (timeRemaining !== null && timeRemaining < 0) {
        status = 'OVERDUE';
      } else if (timeRemaining !== null && timeRemaining < 5) {
        status = 'AT_RISK';
      }

      // Check for idle timeout (no activity > 30 min)
      const lastActivity = new Date(task.lastActivityAt);
      const idleMinutes = Math.round(
        (now.getTime() - lastActivity.getTime()) / 60000
      );
      
      const isIdle = idleMinutes > 30;

      return {
        _id: task._id,
        staff: task.staff,
        taskType: task.taskType,
        description: task.description,
        startedAt: task.startedAt,
        elapsedMinutes,
        estimatedCompletion,
        timeRemaining,
        status,
        context: {
          module: task.context.module,
          entityNumber: task.context.entityNumber,
          clientName: (task.context as any).clientId?.name
        },
        lastActivityAt: task.lastActivityAt,
        isIdle,
        idleMinutes: isIdle ? idleMinutes : 0
      };
    });

    // Summary stats
    const summary = {
      totalActive: formattedTasks.length,
      onTrack: formattedTasks.filter(t => t.status === 'ON_TRACK').length,
      atRisk: formattedTasks.filter(t => t.status === 'AT_RISK').length,
      overdue: formattedTasks.filter(t => t.status === 'OVERDUE').length,
      idle: formattedTasks.filter(t => t.isIdle).length
    };

    return successResponse({
      tasks: formattedTasks,
      summary,
      generatedAt: now
    });

  } catch (error: any) {
    console.error('Error fetching active tasks:', error);
    return errorResponse(error.message || 'Failed to fetch active tasks', 500);
  }
}
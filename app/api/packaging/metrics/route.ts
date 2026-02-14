// app/api/packaging/metrics/route.ts

/**
 * PACKAGING METRICS API
 * 
 * GET /api/packaging/metrics
 * Performance analytics for packaging operations
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { PackagingTask } from '@/lib/models/PackagingFlow';
import { successResponse, errorResponse } from '@/lib/utils/api-response';

/**
 * @route   GET /api/packaging/metrics
 * @desc    Get packaging performance metrics
 * @access  Supervisors, Managers, Admin
 * 
 * @query   {
 *            startDate?: string (ISO),
 *            endDate?: string (ISO),
 *            period?: 'day' | 'week' | 'month' (default: 'week')
 *          }
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const allowedRoles = ['supervisor', 'manager', 'admin'];
    if (!allowedRoles.includes(session.user.role)) {
      return errorResponse('Not authorized to view metrics', 403);
    }

    const { searchParams } = new URL(request.url);
    
    // Calculate date range
    const endDate = searchParams.get('endDate') 
      ? new Date(searchParams.get('endDate')!)
      : new Date();
    
    const startDate = searchParams.get('startDate')
      ? new Date(searchParams.get('startDate')!)
      : new Date(endDate.getTime() - 7 * 24 * 60 * 60 * 1000); // Default 7 days

    const period = searchParams.get('period') || 'week';

    // Get completed tasks in period
    const tasks = await PackagingTask.find({
      createdAt: { $gte: startDate, $lte: endDate },
      overallStatus: { $in: ['DELIVERED', 'HANDED_OFF'] }
    }).lean();

    // Calculate metrics
    const totalTasks = tasks.length;
    
    if (totalTasks === 0) {
      return successResponse({
        period: { start: startDate, end: endDate },
        summary: {
          totalTasks: 0,
          message: 'No completed tasks in this period'
        }
      });
    }

    const accuracyScores = tasks.map((t: any) => t.quality?.accuracyScore || 100);
    const packingTimes = tasks.map((t: any) => t.quality?.packingTimeMinutes || 0);
    const exceptionCounts = tasks.map((t: any) => t.exceptions?.length || 0);

    const metrics = {
      period: { start: startDate, end: endDate },
      summary: {
        totalTasks,
        totalItemsPacked: tasks.reduce((sum: number, t: any) => 
          sum + (t.order?.items?.length || 0), 0),
        averageAccuracy: Math.round(
          accuracyScores.reduce((a: number, b: number) => a + b, 0) / totalTasks
        ),
        averagePackingTimeMinutes: Math.round(
          packingTimes.reduce((a: number, b: number) => a + b, 0) / totalTasks
        ),
        exceptionRate: Math.round(
          (tasks.filter((t: any) => (t.exceptions?.length || 0) > 0).length / totalTasks) * 100
        ),
        onTimeDeliveryRate: Math.round(
          (tasks.filter((t: any) => 
            (t.completedAt || new Date()) <= t.deadline
          ).length / totalTasks) * 100
        )
      },
      quality: {
        perfectPacks: tasks.filter((t: any) => (t.quality?.accuracyScore || 100) === 100).length,
        packsWithMismatches: tasks.filter((t: any) => (t.quality?.mismatchesCount || 0) > 0).length,
        averageMismatchesPerPack: (
          tasks.reduce((sum: number, t: any) => sum + (t.quality?.mismatchesCount || 0), 0) / totalTasks
        ).toFixed(2)
      },
      timing: {
        averageStageTimes: {
          preparation: Math.round(
            tasks.filter((t: any) => t.stages?.preparation?.durationMinutes)
              .reduce((sum: number, t: any) => sum + t.stages.preparation.durationMinutes, 0) /
            tasks.filter((t: any) => t.stages?.preparation?.durationMinutes).length || 0
          ),
          verification: Math.round(
            tasks.filter((t: any) => t.stages?.verification?.durationMinutes)
              .reduce((sum: number, t: any) => sum + t.stages.verification.durationMinutes, 0) /
            tasks.filter((t: any) => t.stages?.verification?.durationMinutes).length || 0
          ),
          labeling: Math.round(
            tasks.filter((t: any) => t.stages?.labeling?.durationMinutes)
              .reduce((sum: number, t: any) => sum + t.stages.labeling.durationMinutes, 0) /
            tasks.filter((t: any) => t.stages?.labeling?.durationMinutes).length || 0
          )
        }
      },
      exceptions: {
        totalExceptions: tasks.reduce((sum: number, t: any) => sum + (t.exceptions?.length || 0), 0),
        byType: tasks.reduce((acc: any, t: any) => {
          t.exceptions?.forEach((e: any) => {
            acc[e.exceptionType] = (acc[e.exceptionType] || 0) + 1;
          });
          return acc;
        }, {})
      },
      trends: {
        daily: await getDailyTrends(startDate, endDate)
      }
    };

    return successResponse(metrics);

  } catch (error: any) {
    console.error('Error fetching metrics:', error);
    return errorResponse(error.message || 'Failed to fetch metrics', 500);
  }
}

async function getDailyTrends(start: Date, end: Date): Promise<any[]> {
  const tasks = await PackagingTask.find({
    createdAt: { $gte: start, $lte: end },
    overallStatus: 'DELIVERED'
  }).lean();

  const dailyMap = new Map();

  tasks.forEach((task: any) => {
    const date = new Date(task.createdAt).toISOString().split('T')[0];
    if (!dailyMap.has(date)) {
      dailyMap.set(date, { date, tasks: 0, accuracy: [], time: [] });
    }
    const day = dailyMap.get(date);
    day.tasks++;
    day.accuracy.push(task.quality?.accuracyScore || 100);
    day.time.push(task.quality?.packingTimeMinutes || 0);
  });

  return Array.from(dailyMap.values()).map((day: any) => ({
    date: day.date,
    tasksCompleted: day.tasks,
    averageAccuracy: Math.round(day.accuracy.reduce((a: number, b: number) => a + b, 0) / day.accuracy.length),
    averageTime: Math.round(day.time.reduce((a: number, b: number) => a + b, 0) / day.time.length)
  })).sort((a: any, b: any) => a.date.localeCompare(b.date));
}
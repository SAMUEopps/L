// app/api/time/summaries/route.ts

/**
 * DAILY SUMMARIES API
 * 
 * GET /api/time/summaries
 * Get aggregated daily performance summaries
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { DailySummary } from '@/lib/models/TimeRecord';
import { Types } from 'mongoose';

const successResponse = (data: any) => 
  NextResponse.json({ success: true, data });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   GET /api/time/summaries
 * @desc    Get daily performance summaries
 * @access  Admin (all), Manager (team), Staff (own)
 * 
 * Query Parameters:
 * - staff: Staff ID
 * - date: Specific date (YYYY-MM-DD)
 * - startDate: Date range start
 * - endDate: Date range end
 * - page: number
 * - limit: number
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
    } else if (searchParams.get('staff')) {
      query.staff = new Types.ObjectId(searchParams.get('staff')!);
    }

    // Date filtering
    const date = searchParams.get('date');
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');

    if (date) {
      const targetDate = new Date(date);
      targetDate.setHours(0, 0, 0, 0);
      query.date = {
        $gte: targetDate,
        $lt: new Date(targetDate.getTime() + 24 * 60 * 60 * 1000)
      };
    } else if (startDate || endDate) {
      query.date = {};
      if (startDate) query.date.$gte = new Date(startDate);
      if (endDate) {
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        query.date.$lte = end;
      }
    }

    // Pagination
    const page = parseInt(searchParams.get('page') || '1');
    const limit = Math.min(parseInt(searchParams.get('limit') || '30'), 90);
    const skip = (page - 1) * limit;

    const [summaries, total] = await Promise.all([
      DailySummary.find(query)
        .populate('staff', 'firstName lastName role')
        .sort({ date: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      DailySummary.countDocuments(query)
    ]);

    // Calculate team averages for comparison
    let teamAverages = null;
    if (query.staff) {
      const staffId = query.staff;
      const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      
      const teamStats = await DailySummary.aggregate([
        {
          $match: {
            staff: { $ne: staffId },
            date: { $gte: thirtyDaysAgo }
          }
        },
        {
          $group: {
            _id: null,
            avgEfficiency: { $avg: '$averageEfficiency' },
            avgTasks: { $avg: '$totalTasks' },
            avgProductiveMinutes: { $avg: '$productiveMinutes' }
          }
        }
      ]);

      const userStats = await DailySummary.aggregate([
        {
          $match: {
            staff: staffId,
            date: { $gte: thirtyDaysAgo }
          }
        },
        {
          $group: {
            _id: null,
            avgEfficiency: { $avg: '$averageEfficiency' },
            avgTasks: { $avg: '$totalTasks' },
            avgProductiveMinutes: { $avg: '$productiveMinutes' }
          }
        }
      ]);

      if (teamStats[0] && userStats[0]) {
        teamAverages = {
          efficiency: {
            user: Math.round(userStats[0].avgEfficiency),
            team: Math.round(teamStats[0].avgEfficiency),
            difference: Math.round(userStats[0].avgEfficiency - teamStats[0].avgEfficiency)
          },
          tasks: {
            user: Math.round(userStats[0].avgTasks * 10) / 10,
            team: Math.round(teamStats[0].avgTasks * 10) / 10,
            difference: Math.round((userStats[0].avgTasks - teamStats[0].avgTasks) * 10) / 10
          },
          productiveTime: {
            user: Math.round(userStats[0].avgProductiveMinutes),
            team: Math.round(teamStats[0].avgProductiveMinutes),
            difference: Math.round(userStats[0].avgProductiveMinutes - teamStats[0].avgProductiveMinutes)
          }
        };
      }
    }

    return successResponse({
      summaries,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      },
      teamAverages,
      summary: {
        totalDays: total,
        averageEfficiency: summaries.length > 0 
          ? Math.round(summaries.reduce((sum, s) => sum + s.averageEfficiency, 0) / summaries.length)
          : 0,
        totalTasks: summaries.reduce((sum, s) => sum + s.totalTasks, 0),
        totalProductiveMinutes: summaries.reduce((sum, s) => sum + s.productiveMinutes, 0)
      }
    });

  } catch (error: any) {
    console.error('[ERROR] Daily summaries API:', error);
    return errorResponse(error.message || 'Server error', 500);
  }
}
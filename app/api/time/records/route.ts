// app/api/time/records/route.ts

/**
 * TIME RECORDS QUERY API
 * 
 * GET /api/time/records
 * Query completed time records with filters
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { TimeRecord } from '@/lib/models/TimeRecord';
import { Types } from 'mongoose';

const successResponse = (data: any) => 
  NextResponse.json({ success: true, data });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   GET /api/time/records
 * @desc    Query time records with filters
 * @access  Admin (all), Manager (team), Staff (own only)
 * 
 * Query Parameters:
 * - staff: Staff ID filter
 * - taskType: ORDER_PROCESSING | PACKING | etc.
 * - outcome: COMPLETED | ESCAPED | TRANSFERRED
 * - isBottleneck: true/false
 * - startDate: ISO date string
 * - endDate: ISO date string
 * - minVariance: number (percent)
 * - module: ORDER | DOCUMENT | etc.
 * - page: number
 * - limit: number (max 100)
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
      // Staff can only see their own records
      query.staff = new Types.ObjectId(userId);
    } else if (userRole === 'manager' && searchParams.get('staff')) {
      // Manager can see their team (simplified - would check team membership)
      query.staff = new Types.ObjectId(searchParams.get('staff')!);
    }
    // Admin sees all (no staff filter unless specified)

    // Apply filters
    if (searchParams.get('staff') && userRole === 'admin') {
      query.staff = new Types.ObjectId(searchParams.get('staff')!);
    }

    if (searchParams.get('taskType')) {
      query.taskType = searchParams.get('taskType');
    }

    if (searchParams.get('outcome')) {
      query.outcome = searchParams.get('outcome');
    }

    // Bottleneck filter
    if (searchParams.get('isBottleneck') === 'true') {
      query['efficiency.variancePercent'] = { $gt: 50 };
    }

    // Date range
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');
    if (startDate || endDate) {
      query.startedAt = {};
      if (startDate) query.startedAt.$gte = new Date(startDate);
      if (endDate) query.startedAt.$lte = new Date(endDate);
    }

    // Minimum variance
    const minVariance = searchParams.get('minVariance');
    if (minVariance) {
      query['efficiency.variancePercent'] = { 
        ...(query['efficiency.variancePercent'] || {}),
        $gte: parseInt(minVariance)
      };
    }

    // Module filter
    if (searchParams.get('module')) {
      query['taskContext.module'] = searchParams.get('module');
    }

    // Exclude in-progress for historical view
    query.isInProgress = false;

    // Pagination
    const page = parseInt(searchParams.get('page') || '1');
    const limit = Math.min(parseInt(searchParams.get('limit') || '50'), 100);
    const skip = (page - 1) * limit;

    // Execute query
    const [records, total] = await Promise.all([
      TimeRecord.find(query)
        .sort({ startedAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('staff', 'firstName lastName role')
        .populate('transferredTo', 'firstName lastName')
        .lean(),
      TimeRecord.countDocuments(query)
    ]);

    // Calculate summary stats
    const summary = await TimeRecord.aggregate([
      { $match: query },
      {
        $group: {
          _id: null,
          totalDuration: { $sum: '$duration' },
          avgEfficiency: { $avg: '$efficiency.variancePercent' },
          bottleneckCount: {
            $sum: {
              $cond: [{ $gt: ['$efficiency.variancePercent', 50] }, 1, 0]
            }
          },
          tasksByType: {
            $push: '$taskType'
          }
        }
      }
    ]);

    // Format records with virtuals
    const formattedRecords = records.map(record => ({
      _id: record._id,
      staff: record.staff,
      taskType: record.taskType,
      description: record.description,
      startedAt: record.startedAt,
      completedAt: record.completedAt,
      duration: record.duration,
      productiveDuration: record.duration - record.totalInterruptionTime,
      efficiency: record.efficiency,
      isBottleneck: record.efficiency.variancePercent > 50,
      outcome: record.outcome,
      transferredTo: record.transferredTo,
      context: record.taskContext,
      device: record.device,
      interruptions: record.interruptions.length,
      notes: record.notes
    }));

    // Count by type
    const tasksByType = formattedRecords.reduce((acc: any, r) => {
      acc[r.taskType] = (acc[r.taskType] || 0) + 1;
      return acc;
    }, {});

    return successResponse({
      records: formattedRecords,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      },
      summary: summary[0] ? {
        totalDuration: summary[0].totalDuration,
        averageEfficiency: Math.round(summary[0].avgEfficiency),
        bottleneckCount: summary[0].bottleneckCount,
        tasksByType
      } : {
        totalDuration: 0,
        averageEfficiency: 0,
        bottleneckCount: 0,
        tasksByType
      }
    });

  } catch (error: any) {
    console.error('Error fetching time records:', error);
    return errorResponse(error.message || 'Failed to fetch records', 500);
  }
}
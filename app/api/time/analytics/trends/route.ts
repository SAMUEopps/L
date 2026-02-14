// app/api/time/analytics/trends/route.ts

/**
 * EFFICIENCY TRENDS API
 * 
 * GET /api/time/analytics/trends
 * Staff performance trends over time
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
 * @route   GET /api/time/analytics/trends
 * @desc    Get efficiency trends for staff or team
 * @access  Admin (all), Manager (team), Staff (own)
 * 
 * Query Parameters:
 * - staff: Staff ID (optional, defaults to self for staff role)
 * - days: Number of days to analyze (default: 30)
 * - taskType: Filter by specific task type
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

    // Determine target staff
    let targetStaffId = searchParams.get('staff');
    
    if (userRole === 'staff') {
      // Staff can only view own trends
      targetStaffId = userId;
    } else if (!targetStaffId && userRole === 'manager') {
      return errorResponse('Staff ID required for manager view', 400);
    }

    const days = parseInt(searchParams.get('days') || '30');
    const taskType = searchParams.get('taskType');

    const startDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    // Build match stage
    const matchStage: any = {
      startedAt: { $gte: startDate },
      isInProgress: false
    };

    if (targetStaffId) {
      matchStage.staff = new Types.ObjectId(targetStaffId);
    }

    if (taskType) {
      matchStage.taskType = taskType;
    }

    // Aggregate daily trends
    const dailyTrends = await TimeRecord.aggregate([
      { $match: matchStage },
      {
        $group: {
          _id: {
            $dateToString: { format: '%Y-%m-%d', date: '$startedAt' }
          },
          avgEfficiency: {
            $avg: {
              $cond: [
                { $gt: ['$efficiency.actualDuration', 0] },
                {
                  $multiply: [
                    {
                      $divide: [
                        '$efficiency.expectedDuration',
                        '$efficiency.actualDuration'
                      ]
                    },
                    100
                  ]
                },
                100
              ]
            }
          },
          avgVariance: { $avg: '$efficiency.variancePercent' },
          taskCount: { $sum: 1 },
          tasks: {
            $push: {
              type: '$taskType',
              variance: '$efficiency.variancePercent',
              rating: '$efficiency.rating'
            }
          }
        }
      },
      { $sort: { _id: 1 } }
    ]);

    // Calculate overall stats
    const overallStats = await TimeRecord.aggregate([
      { $match: matchStage },
      {
        $group: {
          _id: null,
          totalTasks: { $sum: 1 },
          avgEfficiency: {
            $avg: {
              $cond: [
                { $gt: ['$efficiency.actualDuration', 0] },
                {
                  $multiply: [
                    { $divide: ['$efficiency.expectedDuration', '$efficiency.actualDuration'] },
                    100
                  ]
                },
                100
              ]
            }
          },
          avgVariance: { $avg: '$efficiency.variancePercent' },
          ratings: {
            $push: '$efficiency.rating'
          }
        }
      }
    ]);

    // Calculate rating distribution
    const ratingDistribution = overallStats[0]?.ratings.reduce((acc: any, r: string) => {
      acc[r] = (acc[r] || 0) + 1;
      return acc;
    }, {}) || {};

    // Identify consistent bottlenecks and strengths
    const taskTypePerformance = await TimeRecord.aggregate([
      { $match: matchStage },
      {
        $group: {
          _id: '$taskType',
          avgVariance: { $avg: '$efficiency.variancePercent' },
          count: { $sum: 1 }
        }
      },
      { $match: { count: { $gte: 3 } } }
    ]);

    const strengths = taskTypePerformance
      .filter((t: any) => t.avgVariance < 0)
      .map((t: any) => t._id);

    const consistentBottlenecks = taskTypePerformance
      .filter((t: any) => t.avgVariance > 30)
      .map((t: any) => t._id);

    // Compare to previous period
    const previousStartDate = new Date(startDate.getTime() - days * 24 * 60 * 60 * 1000);
    
    const previousStats = await TimeRecord.aggregate([
      {
        $match: {
          ...matchStage,
          startedAt: { $gte: previousStartDate, $lt: startDate }
        }
      },
      {
        $group: {
          _id: null,
          avgEfficiency: {
            $avg: {
              $cond: [
                { $gt: ['$efficiency.actualDuration', 0] },
                {
                  $multiply: [
                    { $divide: ['$efficiency.expectedDuration', '$efficiency.actualDuration'] },
                    100
                  ]
                },
                100
              ]
            }
          }
        }
      }
    ]);

    const currentEfficiency = overallStats[0]?.avgEfficiency || 0;
    const previousEfficiency = previousStats[0]?.avgEfficiency || currentEfficiency;
    const improvement = ((currentEfficiency - previousEfficiency) / previousEfficiency * 100).toFixed(1);

    // Populate staff info if specific staff requested
    let staffInfo = null;
    if (targetStaffId) {
      const Staff = mongoose.model('Staff');
      staffInfo = await Staff.findById(targetStaffId).select('firstName lastName role');
    }

    return successResponse({
      staff: staffInfo ? {
        _id: staffInfo._id,
        name: `${staffInfo.firstName} ${staffInfo.lastName}`,
        role: staffInfo.role
      } : null,
      period: `Last ${days} days`,
      trend: dailyTrends.map((d: any) => ({
        date: d._id,
        avgEfficiency: Math.round(d.avgEfficiency),
        avgVariance: Math.round(d.avgVariance),
        taskCount: d.taskCount
      })),
      overall: {
        totalTasks: overallStats[0]?.totalTasks || 0,
        averageEfficiency: Math.round(currentEfficiency),
        averageVariance: Math.round(overallStats[0]?.avgVariance || 0),
        improvement: `${improvement}%`,
        ratingDistribution
      },
      analysis: {
        strengths,
        consistentBottlenecks,
        recommendations: generateTrendRecommendations(consistentBottlenecks, strengths)
      },
      generatedAt: new Date()
    });

  } catch (error: any) {
    console.error('Error fetching trends:', error);
    return errorResponse(error.message || 'Failed to fetch trends', 500);
  }
}

function generateTrendRecommendations(bottlenecks: string[], strengths: string[]): string[] {
  const recommendations: string[] = [];
  
  if (bottlenecks.includes('PACKING')) {
    recommendations.push('Focus on packing efficiency - consider additional training or process review');
  }
  if (bottlenecks.includes('DELIVERY')) {
    recommendations.push('Review delivery planning and route optimization');
  }
  if (strengths.includes('ORDER_PROCESSING')) {
    recommendations.push('Leverage order processing expertise for team training');
  }
  if (strengths.includes('CLIENT_MESSAGE')) {
    recommendations.push('Strong client communication skills - consider mentoring others');
  }
  
  return recommendations;
}
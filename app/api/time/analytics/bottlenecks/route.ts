// app/api/time/analytics/bottlenecks/route.ts

/**
 * BOTTLENECK ANALYSIS API
 * 
 * GET /api/time/analytics/bottlenecks
 * Identify process bottlenecks and inefficiencies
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
 * @route   GET /api/time/analytics/bottlenecks
 * @desc    Analyze bottlenecks in task execution
 * @access  Admin, Manager
 * 
 * Query Parameters:
 * - startDate: Analysis period start
 * - endDate: Analysis period end
 * - threshold: Variance percentage threshold (default: 50)
 * - minOccurrences: Minimum occurrences to report (default: 3)
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    if (!['admin', 'manager'].includes(session.user.role)) {
      return errorResponse('Insufficient permissions', 403);
    }

    const { searchParams } = new URL(request.url);

    // Date range
    const endDate = searchParams.get('endDate') ? 
      new Date(searchParams.get('endDate')!) : new Date();
    const startDate = searchParams.get('startDate') ? 
      new Date(searchParams.get('startDate')!) : 
      new Date(endDate.getTime() - 7 * 24 * 60 * 60 * 1000); // Default 7 days

    const threshold = parseInt(searchParams.get('threshold') || '50');
    const minOccurrences = parseInt(searchParams.get('minOccurrences') || '3');

    // Aggregate bottleneck data
    const bottlenecks = await TimeRecord.aggregate([
      {
        $match: {
          startedAt: { $gte: startDate, $lte: endDate },
          isInProgress: false,
          'efficiency.variancePercent': { $gt: threshold }
        }
      },
      {
        $group: {
          _id: '$taskType',
          count: { $sum: 1 },
          avgVariancePercent: { $avg: '$efficiency.variancePercent' },
          totalImpactMinutes: { $sum: '$efficiency.variance' },
          maxVariance: { $max: '$efficiency.variancePercent' },
          affectedStaff: { $addToSet: '$staff' },
          records: { $push: '$_id' }
        }
      },
      {
        $match: {
          count: { $gte: minOccurrences }
        }
      },
      {
        $sort: { count: -1 }
      }
    ]);

    // Populate staff details
    const populatedBottlenecks = await Promise.all(
      bottlenecks.map(async (b: any) => {
        const staffDetails = await TimeRecord.find({
          _id: { $in: b.records.slice(0, 5) } // Sample records
        })
        .populate('staff', 'firstName lastName')
        .select('staff efficiency notes');

        const commonNotes = analyzeCommonReasons(staffDetails.map((r: any) => r.notes));

        return {
          taskType: b._id,
          count: b.count,
          avgVariancePercent: Math.round(b.avgVariancePercent),
          totalImpactMinutes: Math.round(b.totalImpactMinutes),
          maxVariancePercent: Math.round(b.maxVariance),
          affectedStaffCount: b.affectedStaff.length,
          affectedStaff: staffDetails.map((s: any) => ({
            name: `${s.staff.firstName} ${s.staff.lastName}`,
            variance: s.efficiency.variancePercent
          })),
          commonReasons: commonNotes,
          sampleRecords: b.records.slice(0, 3)
        };
      })
    );

    // Generate recommendations
    const recommendations = generateRecommendations(populatedBottlenecks);

    return successResponse({
      period: {
        start: startDate,
        end: endDate
      },
      threshold: `${threshold}%`,
      totalBottlenecks: populatedBottlenecks.reduce((sum, b) => sum + b.count, 0),
      bottlenecks: populatedBottlenecks,
      recommendations,
      generatedAt: new Date()
    });

  } catch (error: any) {
    console.error('Error analyzing bottlenecks:', error);
    return errorResponse(error.message || 'Analysis failed', 500);
  }
}

// Helper to analyze common reasons from notes
function analyzeCommonReasons(notes: string[]): string[] {
  const reasons: Record<string, number> = {};
  
  const keywords = [
    'stock', 'inventory', 'missing', 'delay', 'traffic', 'vehicle',
    'client', 'approval', 'system', 'error', 'waiting', 'breakdown'
  ];

  notes.forEach(note => {
    if (!note) return;
    const lowerNote = note.toLowerCase();
    
    keywords.forEach(keyword => {
      if (lowerNote.includes(keyword)) {
        reasons[keyword] = (reasons[keyword] || 0) + 1;
      }
    });
  });

  return Object.entries(reasons)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([reason, count]) => reason);
}

// Generate recommendations based on bottlenecks
function generateRecommendations(bottlenecks: any[]): string[] {
  const recommendations: string[] = [];

  bottlenecks.forEach(b => {
    if (b.taskType === 'PACKING' && b.count > 5) {
      recommendations.push('Consider warehouse reorganization to reduce packing time');
    }
    if (b.taskType === 'DELIVERY' && b.avgVariancePercent > 60) {
      recommendations.push('Review delivery routes and vehicle maintenance schedules');
    }
    if (b.taskType === 'ORDER_PROCESSING' && b.count > 10) {
      recommendations.push('Investigate order complexity - may need workflow simplification');
    }
    if (b.commonReasons.includes('system') || b.commonReasons.includes('error')) {
      recommendations.push('System performance issues detected - IT review recommended');
    }
  });

  return recommendations;
}
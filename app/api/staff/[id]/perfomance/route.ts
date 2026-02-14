// app/api/staff/[id]/performance/route.ts

/**
 * STAFF PERFORMANCE API
 * 
 * GET /api/staff/:id/performance - Get detailed performance metrics
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import Staff from '@/lib/models/Staff';
import { authenticateRequest, hasPermission } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

interface RouteParams {
  params: { id: string };
}

/**
 * @route   GET /api/staff/:id/performance
 * @desc    Get comprehensive performance metrics for staff member
 * @access  Admin (any staff), Staff (own performance only)
 * 
 * @query   {
 *            period?: string (YYYY-MM, default: current month),
 *            compareTo?: string (YYYY-MM, previous period for comparison),
 *            detailLevel?: 'summary' | 'detailed' | 'full' (default: 'detailed')
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     period: string,
 *     staff: { id, name, role },
 *     summary: {
 *       performanceScore: number (0-100),
 *       rank: number,
 *       trend: 'up' | 'down' | 'stable',
 *       vsLastMonth: string
 *     },
 *     metrics: {
 *       activity: { totalActions, byResource: {...} },
 *       quality: { errorRate, correctionsNeeded, accuracyScore },
 *       efficiency: { avgProcessingTime, tasksCompletedOnTime },
 *       financial: { revenueHandled, avgOrderValue, discountsAuthorized }
 *     },
 *     attendance: {
 *       daysPresent: number,
 *       lateArrivals: number,
 *       punctualityScore: number
 *     },
 *     comparison: { vsTeamAverage: {...}, vsLastMonth: {...} },
 *     highlights: [...],
 *     recommendations: [...]
 *   }
 * }
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const { id } = params;

    // Authenticate
    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    // Check permissions
    const isSelf = id === 'me' || id === auth.userId;
    const canViewAny = hasPermission(auth, 'STAFF', 'READ') || hasPermission(auth, 'REPORT', 'READ');

    if (!isSelf && !canViewAny) {
      return errors.forbidden();
    }

    // Get staff
    let staff;
    if (id === 'me') {
      staff = await Staff.findOne({ user: new Types.ObjectId(auth.userId) });
    } else {
      staff = await Staff.findById(id);
    }

    if (!staff) {
      return errors.notFound('Staff member');
    }

    // Parse query parameters
    const { searchParams } = new URL(request.url);
    const now = new Date();
    const period = searchParams.get('period') || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const compareTo = searchParams.get('compareTo');
    const detailLevel = searchParams.get('detailLevel') || 'detailed';

    // Calculate period dates
    const [year, month] = period.split('-').map(Number);
    const periodStart = new Date(year, month - 1, 1);
    const periodEnd = new Date(year, month, 0, 23, 59, 59);

    // Get activity for period
    const periodActivity = staff.activity?.filter((a: any) => {
      const ts = new Date(a.timestamp);
      return ts >= periodStart && ts <= periodEnd;
    }) || [];

    // Calculate metrics
    const metrics = calculateMetrics(periodActivity, staff.metrics);

    // Get comparison data if requested
    let comparison = null;
    if (compareTo) {
      const [compYear, compMonth] = compareTo.split('-').map(Number);
      const compStart = new Date(compYear, compMonth - 1, 1);
      const compEnd = new Date(compYear, compMonth, 0, 23, 59, 59);
      
      const compActivity = staff.activity?.filter((a: any) => {
        const ts = new Date(a.timestamp);
        return ts >= compStart && ts <= compEnd;
      }) || [];
      
      const compMetrics = calculateMetrics(compActivity, staff.metrics);
      comparison = generateComparison(metrics, compMetrics);
    }

    // Get team comparison if admin
    let teamComparison = null;
    if (canViewAny && detailLevel === 'full') {
      teamComparison = await getTeamComparison(staff.role.name, period);
    }

    // Generate highlights and recommendations
    const highlights = generateHighlights(metrics, staff);
    const recommendations = generateRecommendations(metrics, staff);

    // Calculate performance score (0-100)
    const performanceScore = calculatePerformanceScore(metrics);

    const response: any = {
      period,
      staff: {
        id: staff._id,
        name: `${staff.firstName} ${staff.lastName}`,
        role: staff.role.name,
        displayRole: staff.role.displayName
      },
      summary: {
        performanceScore,
        trend: comparison ? (performanceScore > comparison.previousScore ? 'up' : performanceScore < comparison.previousScore ? 'down' : 'stable') : 'stable',
        vsLastMonth: comparison ? `${comparison.percentageChange > 0 ? '+' : ''}${comparison.percentageChange}%` : undefined
      },
      metrics: detailLevel !== 'summary' ? {
        activity: {
          totalActions: periodActivity.length,
          byResource: countByResource(periodActivity),
          byAction: countByAction(periodActivity)
        },
        quality: {
          errorRate: metrics.errorRate,
          documentsIssued: metrics.documentsIssued,
          documentsVoided: metrics.documentsVoided,
          accuracyScore: Math.max(0, 100 - (metrics.errorRate * 10))
        },
        efficiency: {
          avgPackingTimeMinutes: metrics.avgPackingTime,
          avgOrderProcessingTime: metrics.avgOrderTime,
          ordersCreated: metrics.ordersCreated,
          ordersProcessed: metrics.ordersProcessed
        },
        financial: detailLevel === 'full' ? {
          revenueHandled: metrics.revenueHandled,
          avgOrderValue: metrics.avgOrderValue,
          totalDiscounts: metrics.totalDiscounts
        } : undefined
      } : undefined,
      highlights: detailLevel !== 'summary' ? highlights : undefined,
      recommendations: detailLevel === 'full' ? recommendations : undefined
    };

    if (comparison) {
      response.comparison = {
        vsPreviousPeriod: comparison
      };
    }

    if (teamComparison) {
      response.comparison = {
        ...response.comparison,
        vsTeamAverage: teamComparison
      };
    }

    return successResponse(response);

  } catch (error) {
    console.error('Get performance error:', error);
    return errors.serverError();
  }
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

function calculateMetrics(activity: any[], storedMetrics: any) {
  const metrics = {
    ordersCreated: 0,
    ordersProcessed: 0,
    documentsIssued: 0,
    documentsVoided: 0,
    errorRate: 0,
    avgPackingTime: 0,
    avgOrderTime: 0,
    revenueHandled: 0,
    avgOrderValue: 0,
    totalDiscounts: 0
  };

  for (const act of activity) {
    switch (act.action) {
      case 'ORDER_CREATED':
        metrics.ordersCreated++;
        if (act.details?.metadata?.orderValue) {
          metrics.revenueHandled += act.details.metadata.orderValue;
        }
        break;
      case 'ORDER_PROCESSED':
      case 'ORDER_PACKED':
        metrics.ordersProcessed++;
        if (act.duration) {
          metrics.avgPackingTime += act.duration;
        }
        break;
      case 'INVOICE_ISSUED':
      case 'QUOTATION_ISSUED':
      case 'CASH_SALE_ISSUED':
        metrics.documentsIssued++;
        break;
      case 'INVOICE_VOIDED':
        metrics.documentsVoided++;
        break;
    }
  }

  // Calculate averages
  if (metrics.ordersProcessed > 0) {
    metrics.avgPackingTime = Math.round((metrics.avgPackingTime / metrics.ordersProcessed / 60) * 100) / 100;
  }
  
  if (metrics.ordersCreated > 0) {
    metrics.avgOrderValue = Math.round((metrics.revenueHandled / metrics.ordersCreated) * 100) / 100;
  }

  if (metrics.documentsIssued > 0) {
    metrics.errorRate = Math.round((metrics.documentsVoided / metrics.documentsIssued) * 1000) / 10;
  }

  return metrics;
}

function countByResource(activity: any[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const act of activity) {
    counts[act.resource] = (counts[act.resource] || 0) + 1;
  }
  return counts;
}

function countByAction(activity: any[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const act of activity) {
    counts[act.action] = (counts[act.action] || 0) + 1;
  }
  return counts;
}

function generateComparison(current: any, previous: any) {
  const currentScore = current.ordersCreated + current.documentsIssued - (current.errorRate * 10);
  const previousScore = previous.ordersCreated + previous.documentsIssued - (previous.errorRate * 10);
  
  const percentageChange = previousScore > 0 
    ? Math.round(((currentScore - previousScore) / previousScore) * 1000) / 10
    : 0;

  return {
    previousScore,
    currentScore,
    percentageChange,
    previousOrders: previous.ordersCreated,
    currentOrders: current.ordersCreated,
    previousErrorRate: previous.errorRate,
    currentErrorRate: current.errorRate
  };
}

async function getTeamComparison(roleName: string, period: string) {
  // Aggregate all staff with same role
  const [year, month] = period.split('-').map(Number);
  const periodStart = new Date(year, month - 1, 1);
  const periodEnd = new Date(year, month, 0, 23, 59, 59);

  const teamStats = await Staff.aggregate([
    { 
      $match: { 
        'role.name': roleName, 
        isActive: true 
      } 
    },
    { $unwind: '$activity' },
    {
      $match: {
        'activity.timestamp': { $gte: periodStart, $lte: periodEnd }
      }
    },
    {
      $group: {
        _id: null,
        avgOrders: { $avg: { $cond: [{ $eq: ['$activity.action', 'ORDER_CREATED'] }, 1, 0] } },
        avgErrorRate: { $avg: '$metrics.errorRatePercent' }
      }
    }
  ]);

  return teamStats[0] || { avgOrders: 0, avgErrorRate: 0 };
}

function generateHighlights(metrics: any, staff: any): any[] {
  const highlights = [];

  if (metrics.ordersCreated > 50) {
    highlights.push({
      type: 'achievement',
      title: 'High Volume Month',
      description: `${metrics.ordersCreated} orders created`
    });
  }

  if (metrics.errorRate < 2) {
    highlights.push({
      type: 'quality',
      title: 'Excellent Accuracy',
      description: `${metrics.errorRate}% error rate`
    });
  }

  if (metrics.avgPackingTime < 15) {
    highlights.push({
      type: 'efficiency',
      title: 'Fast Processing',
      description: `${metrics.avgPackingTime} min avg packing time`
    });
  }

  return highlights;
}

function generateRecommendations(metrics: any, staff: any): any[] {
  const recommendations = [];

  if (metrics.errorRate > 5) {
    recommendations.push({
      type: 'training',
      priority: 'high',
      suggestion: 'Document handling refresher',
      reason: 'Error rate above 5%'
    });
  }

  if (metrics.avgPackingTime > 30) {
    recommendations.push({
      type: 'efficiency',
      priority: 'medium',
      suggestion: 'Packing process review',
      reason: 'Packing time above 30 minutes average'
    });
  }

  return recommendations;
}

function calculatePerformanceScore(metrics: any): number {
  // Weighted scoring
  const orderScore = Math.min(metrics.ordersCreated / 100 * 40, 40); // 40% weight, max 40 pts
  const qualityScore = Math.max(0, 30 - (metrics.errorRate * 3)); // 30% weight
  const speedScore = Math.max(0, 30 - (metrics.avgPackingTime / 2)); // 30% weight
  
  return Math.round(orderScore + qualityScore + speedScore);
}
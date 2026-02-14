// app/api/staff/performance/team/route.ts

/**
 * TEAM PERFORMANCE API
 * 
 * GET /api/staff/performance/team - Get team-wide performance metrics
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import Staff from '@/lib/models/Staff';
import { authenticateRequest, hasPermission } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';

/**
 * @route   GET /api/staff/performance/team
 * @desc    Get team performance dashboard data
 * @access  Admin, Manager, or anyone with REPORT_READ permission
 * 
 * @query   {
 *            period?: string (YYYY-MM, default: current month),
 *            groupBy?: 'role' | 'individual' (default: 'role'),
 *            includeInactive?: boolean (default: false)
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     period: string,
 *     summary: {
 *       totalStaff: number,
 *       activeStaff: number,
 *       totalActions: number,
 *       teamRevenue: number,
 *       averagePerformanceScore: number
 *     },
 *     byRole: [
 *       {
 *         role: string,
 *         count: number,
 *         totalActions: number,
 *         avgErrorRate: number,
 *         topPerformer: Staff
 *       }
 *     ],
 *     individuals: [
 *       {
 *         rank: number,
 *         staff: Staff,
 *         score: number,
 *         metrics: {...},
 *         trend: 'up' | 'down' | 'stable'
 *       }
 *     ],
 *     alerts: [
 *       {
 *         type: 'high-error-rate' | 'low-activity' | 'overdue-tasks',
 *         staffId: string,
 *         staffName: string,
 *         message: string,
 *         severity: 'warning' | 'critical'
 *       }
 *     ]
 *   }
 * }
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    // Check permissions - need report or staff read access
    if (!hasPermission(auth, 'REPORT', 'READ') && !hasPermission(auth, 'STAFF', 'READ')) {
      return errors.forbidden();
    }

    // Parse query
    const { searchParams } = new URL(request.url);
    const now = new Date();
    const period = searchParams.get('period') || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const groupBy = searchParams.get('groupBy') || 'role';
    const includeInactive = searchParams.get('includeInactive') === 'true';

    const [year, month] = period.split('-').map(Number);
    const periodStart = new Date(year, month - 1, 1);
    const periodEnd = new Date(year, month, 0, 23, 59, 59);

    // Build base query
    const query: any = {};
    if (!includeInactive) {
      query.isActive = true;
    }

    // Get all staff with activity in period
    const allStaff = await Staff.find(query)
      .select('firstName lastName role.name role.displayName metrics activity isActive')
      .lean();

    // Calculate period stats for each staff
    const staffWithStats = allStaff.map((staff: any) => {
      const periodActivity = (staff.activity || []).filter((a: any) => {
        const ts = new Date(a.timestamp);
        return ts >= periodStart && ts <= periodEnd;
      });

      const stats = {
        totalActions: periodActivity.length,
        ordersCreated: periodActivity.filter((a: any) => a.action === 'ORDER_CREATED').length,
        documentsIssued: periodActivity.filter((a: any) => 
          ['INVOICE_ISSUED', 'QUOTATION_ISSUED', 'CASH_SALE_ISSUED'].includes(a.action)
        ).length,
        errors: periodActivity.filter((a: any) => a.action === 'INVOICE_VOIDED').length,
        errorRate: 0,
        revenue: periodActivity.reduce((sum: number, a: any) => 
          sum + (a.details?.metadata?.orderValue || 0), 0
        )
      };

      stats.errorRate = stats.documentsIssued > 0 
        ? Math.round((stats.errors / stats.documentsIssued) * 1000) / 10 
        : 0;

      // Performance score (0-100)
      const score = Math.min(100, Math.round(
        (stats.ordersCreated / 50 * 40) + // 40% volume
        (Math.max(0, 30 - stats.errorRate)) + // 30% quality
        30 // 30% base for active staff
      ));

      return {
        ...staff,
        periodStats: stats,
        performanceScore: score
      };
    });

    // Group by role
    const byRole: Record<string, any> = {};
    for (const staff of staffWithStats) {
      const roleName = staff.role?.name || 'UNKNOWN';
      
      if (!byRole[roleName]) {
        byRole[roleName] = {
          role: roleName,
          displayName: staff.role?.displayName || roleName,
          count: 0,
          staff: [],
          totalActions: 0,
          totalRevenue: 0,
          avgErrorRate: 0,
          avgScore: 0
        };
      }

      byRole[roleName].count++;
      byRole[roleName].staff.push(staff);
      byRole[roleName].totalActions += staff.periodStats.totalActions;
      byRole[roleName].totalRevenue += staff.periodStats.revenue;
    }

    // Calculate averages per role
    for (const role of Object.values(byRole) as any[]) {
      role.avgErrorRate = Math.round(
        role.staff.reduce((sum: number, s: any) => sum + s.periodStats.errorRate, 0) / role.count * 10
      ) / 10;
      
      role.avgScore = Math.round(
        role.staff.reduce((sum: number, s: any) => sum + s.performanceScore, 0) / role.count
      );

      // Find top performer
      role.topPerformer = role.staff
        .sort((a: any, b: any) => b.performanceScore - a.performanceScore)[0];
      
      // Remove full staff array from response to reduce size
      delete role.staff;
    }

    // Rank individuals
    const rankedIndividuals = staffWithStats
      .sort((a: any, b: any) => b.performanceScore - a.performanceScore)
      .map((s: any, index: number) => ({
        rank: index + 1,
        staff: {
          id: s._id,
          name: `${s.firstName} ${s.lastName}`,
          role: s.role?.displayName || s.role?.name,
          isActive: s.isActive
        },
        score: s.performanceScore,
        metrics: s.periodStats,
        trend: 'stable' // Would compare to previous period
      }))
      .slice(0, 20); // Top 20

    // Generate alerts
    const alerts = [];
    for (const staff of staffWithStats) {
      if (staff.periodStats.errorRate > 5) {
        alerts.push({
          type: 'high-error-rate',
          staffId: staff._id,
          staffName: `${staff.firstName} ${staff.lastName}`,
          message: `Error rate ${staff.periodStats.errorRate}% exceeds 5% threshold`,
          severity: 'warning'
        });
      }
      
      if (staff.isActive && staff.periodStats.totalActions === 0) {
        alerts.push({
          type: 'low-activity',
          staffId: staff._id,
          staffName: `${staff.firstName} ${staff.lastName}`,
          message: 'No recorded activity this period',
          severity: 'warning'
        });
      }
    }

    // Calculate summary
    const activeStaff = staffWithStats.filter((s: any) => s.isActive);
    const summary = {
      totalStaff: allStaff.length,
      activeStaff: activeStaff.length,
      totalActions: staffWithStats.reduce((sum: number, s: any) => sum + s.periodStats.totalActions, 0),
      teamRevenue: staffWithStats.reduce((sum: number, s: any) => sum + s.periodStats.revenue, 0),
      averagePerformanceScore: activeStaff.length > 0
        ? Math.round(activeStaff.reduce((sum: number, s: any) => sum + s.performanceScore, 0) / activeStaff.length)
        : 0
    };

    return successResponse({
      period,
      summary,
      byRole: Object.values(byRole),
      individuals: groupBy === 'individual' ? rankedIndividuals : undefined,
      alerts: alerts.slice(0, 10) // Limit alerts
    });

  } catch (error) {
    console.error('Team performance error:', error);
    return errors.serverError();
  }
}
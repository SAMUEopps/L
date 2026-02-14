// app/api/dashboard/widgets/[type]/route.ts
/**
 * WIDGET DATA API
 * 
 * GET /api/dashboard/widgets/:type
 * Get real-time data for a specific widget type
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { DashboardConfig, DashboardCache, DashboardEngine, WidgetType } from '@/lib/models/Dashboard';
import { Types } from 'mongoose';

interface RouteParams {
  params: { type: string };
}

const successResponse = (data: any) => 
  NextResponse.json({ success: true, data });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   GET /api/dashboard/widgets/:type
 * @desc    Get real-time widget data with caching
 * @access  Private - Any authenticated user
 * 
 * Query Parameters:
 * - dashboardId: string - Specific dashboard config to use
 * - forceRefresh: boolean - Bypass cache
 * - dateRange: TODAY | WEEK | MONTH | QUARTER | YEAR
 * - staffId: string - Filter by staff
 * - category: string - Filter by category
 * - limit: number - Limit results
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { type } = params;
    const { searchParams } = new URL(request.url);
    
    // Validate widget type
    const validTypes: WidgetType[] = [
      'PROFIT_TODAY', 'PROFIT_CHART', 'SALES_TODAY', 'SALES_CHART',
      'REVENUE_BY_CATEGORY', 'PENDING_ORDERS', 'ORDERS_QUEUE',
      'PACKING_STATUS', 'DELIVERY_STATUS', 'STOCK_ALERTS', 'LOW_STOCK_ITEMS',
      'STAFF_ACTIVITY', 'STAFF_PERFORMANCE', 'CLIENT_DEBT', 'AGING_RECEIVABLES',
      'TOP_CLIENTS', 'PENDING_APPROVALS', 'EXCEPTIONS_ALERT', 'TIME_METRICS',
      'MESSAGES_UNREAD', 'RECENT_ACTIVITY', 'QUICK_ACTIONS', 'CASH_POSITION',
      'BANK_RECONCILIATION', 'DAILY_TARGET', 'WEEKLY_COMPARISON', 'NOTIFICATIONS'
    ];

    if (!validTypes.includes(type as WidgetType)) {
      return errorResponse(`Invalid widget type: ${type}`, 400);
    }

    const userId = new Types.ObjectId(session.user.id);
    const forceRefresh = searchParams.get('forceRefresh') === 'true';
    
    // Build filter object from query params
    const filters: any = {};
    if (searchParams.get('dateRange')) filters.dateRange = searchParams.get('dateRange');
    if (searchParams.get('staffId')) filters.staffId = new Types.ObjectId(searchParams.get('staffId')!);
    if (searchParams.get('category')) filters.category = searchParams.get('category');
    if (searchParams.get('limit')) filters.limit = parseInt(searchParams.get('limit')!);

    // Get dashboard configuration
    let config: any;
    const dashboardId = searchParams.get('dashboardId');
    
    if (dashboardId) {
      config = await DashboardConfig.findById(dashboardId);
    } else {
      config = await DashboardConfig.findOne({ owner: userId, isDefault: true });
    }

    if (!config) {
      // Use default empty config with standard alerts
      config = { alerts: {}, widgets: [] };
    }

    // Check cache unless force refresh
    const cacheKey = `${type}_${JSON.stringify(filters)}`;
    
    if (!forceRefresh) {
      const cached = await DashboardCache.findOne({
        widgetType: type,
        cacheKey,
        expiresAt: { $gt: new Date() }
      });

      if (cached) {
        return successResponse({
          ...cached.data,
          widgetType: type,
          calculatedAt: cached.calculatedAt,
          fromCache: true
        });
      }
    }

    // Calculate fresh data using DashboardEngine
    let data: any;
    const startTime = Date.now();

    switch (type) {
      case 'PROFIT_TODAY':
        data = await DashboardEngine.calculateProfitToday();
        break;
      case 'SALES_TODAY':
      case 'SALES_CHART':
        data = await DashboardEngine.calculateSalesData(filters.dateRange || 'TODAY');
        break;
      case 'PENDING_ORDERS':
        data = await DashboardEngine.calculatePendingOrders();
        break;
      case 'PACKING_STATUS':
        data = await DashboardEngine.calculatePackingStatus();
        break;
      case 'STOCK_ALERTS':
        data = await DashboardEngine.calculateStockAlerts(config.alerts);
        break;
      case 'STAFF_ACTIVITY':
        data = await DashboardEngine.calculateStaffActivity();
        break;
      case 'CLIENT_DEBT':
      case 'AGING_RECEIVABLES':
        data = await DashboardEngine.calculateClientDebt();
        break;
      case 'TIME_METRICS':
        data = await DashboardEngine.calculateTimeMetrics();
        break;
      default:
        data = { message: 'Widget data not yet implemented', type };
    }

    const calculationTime = Date.now() - startTime;

    // Cache the result
    const widgetConfig = config.widgets.find((w: any) => w.type === type);
    const cacheDuration = widgetConfig?.refreshInterval || 60;

    await DashboardCache.create({
      widgetType: type,
      cacheKey,
      data,
      calculatedAt: new Date(),
      expiresAt: new Date(Date.now() + cacheDuration * 1000),
      refreshCount: 0
    });

    return successResponse({
      ...data,
      widgetType: type,
      calculatedAt: new Date(),
      calculationTimeMs: calculationTime,
      fromCache: false
    });

  } catch (error: any) {
    console.error(`[ERROR] Get widget data for ${params.type}:`, error);
    return errorResponse(error.message || 'Server error', 500);
  }
}
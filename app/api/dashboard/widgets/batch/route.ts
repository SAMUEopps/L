// app/api/dashboard/widgets/batch/route.ts
/**
 * BATCH WIDGET DATA API
 * 
 * POST /api/dashboard/widgets/batch
 * Get data for multiple widgets in a single request
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { DashboardConfig, DashboardCache, DashboardEngine, WidgetType } from '@/lib/models/Dashboard';
import { Types } from 'mongoose';

const successResponse = (data: any) => 
  NextResponse.json({ success: true, data });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   POST /api/dashboard/widgets/batch
 * @desc    Get data for multiple widgets at once
 * @access  Private - Any authenticated user
 * 
 * Request Body:
 * {
 *   "widgets": ["PROFIT_TODAY", "SALES_TODAY", "PENDING_ORDERS"],
 *   "dashboardId": "optional-config-id",
 *   "dateRange": "TODAY",
 *   "forceRefresh": false
 * }
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const body = await request.json();

    if (!body.widgets || !Array.isArray(body.widgets) || body.widgets.length === 0) {
      return errorResponse('Widgets array is required');
    }

    if (body.widgets.length > 10) {
      return errorResponse('Maximum 10 widgets per batch request', 400);
    }

    const userId = new Types.ObjectId(session.user.id);
    const forceRefresh = body.forceRefresh || false;

    // Get dashboard config for alerts
    let config: any;
    if (body.dashboardId) {
      config = await DashboardConfig.findById(body.dashboardId);
    } else {
      config = await DashboardConfig.findOne({ owner: userId, isDefault: true });
    }

    const alerts = config?.alerts || {};

    // Fetch all widget data in parallel
    const results = await Promise.all(
      body.widgets.map(async (type: WidgetType) => {
        try {
          // Check cache first
          const cacheKey = `${type}_${JSON.stringify(body.filters || {})}`;
          
          if (!forceRefresh) {
            const cached = await DashboardCache.findOne({
              widgetType: type,
              cacheKey,
              expiresAt: { $gt: new Date() }
            });
            
            if (cached) {
              return {
                type,
                data: cached.data,
                fromCache: true,
                calculatedAt: cached.calculatedAt
              };
            }
          }

          // Calculate fresh
          let data: any;
          switch (type) {
            case 'PROFIT_TODAY':
              data = await DashboardEngine.calculateProfitToday();
              break;
            case 'SALES_TODAY':
            case 'SALES_CHART':
              data = await DashboardEngine.calculateSalesData(body.dateRange || 'TODAY');
              break;
            case 'PENDING_ORDERS':
              data = await DashboardEngine.calculatePendingOrders();
              break;
            case 'PACKING_STATUS':
              data = await DashboardEngine.calculatePackingStatus();
              break;
            case 'STOCK_ALERTS':
              data = await DashboardEngine.calculateStockAlerts(alerts);
              break;
            case 'STAFF_ACTIVITY':
              data = await DashboardEngine.calculateStaffActivity();
              break;
            case 'CLIENT_DEBT':
              data = await DashboardEngine.calculateClientDebt();
              break;
            case 'TIME_METRICS':
              data = await DashboardEngine.calculateTimeMetrics();
              break;
            default:
              data = { message: 'Not implemented' };
          }

          // Cache result
          const cacheDuration = 60;
          await DashboardCache.create({
            widgetType: type,
            cacheKey,
            data,
            calculatedAt: new Date(),
            expiresAt: new Date(Date.now() + cacheDuration * 1000),
            refreshCount: 0
          });

          return {
            type,
            data,
            fromCache: false,
            calculatedAt: new Date()
          };

        } catch (err: any) {
          return {
            type,
            error: err.message,
            data: null
          };
        }
      })
    );

    // Build response object
    const responseData: any = {};
    results.forEach((result: any) => {
      responseData[result.type] = result;
    });

    return successResponse({
      widgets: responseData,
      fetchedAt: new Date(),
      totalWidgets: body.widgets.length,
      successful: results.filter((r: any) => !r.error).length,
      failed: results.filter((r: any) => r.error).length
    });

  } catch (error: any) {
    console.error('[ERROR] Batch widget data:', error);
    return errorResponse(error.message || 'Server error', 500);
  }
}
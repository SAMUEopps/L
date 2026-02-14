// app/api/dashboard/mobile/route.ts
/**
 * MOBILE DASHBOARD API
 * 
 * GET /api/dashboard/mobile
 * Simplified dashboard optimized for mobile screens
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { DashboardConfig, DashboardEngine } from '@/lib/models/Dashboard';
import { Types } from 'mongoose';

const successResponse = (data: any) => 
  NextResponse.json({ success: true, data });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   GET /api/dashboard/mobile
 * @desc    Get mobile-optimized dashboard data
 * @access  Private - Any authenticated user
 * 
 * Returns simplified view with:
 * - Key summary numbers
 * - Critical alerts only
 * - Quick actions
 * - Limited widget set optimized for small screens
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const userId = new Types.ObjectId(session.user.id);
    const userRole = session.user.role;

    // Get user's dashboard config
    const config = await DashboardConfig.findOne({
      $or: [
        { owner: userId, isDefault: true },
        { 'sharedWith.staffId': userId }
      ]
    });

    // Determine which widgets to show on mobile
    const mobileWidgetTypes = ['PROFIT_TODAY', 'PENDING_ORDERS', 'STOCK_ALERTS', 'NOTIFICATIONS'];
    
    // Fetch data for mobile widgets in parallel
    const widgetData = await Promise.all(
      mobileWidgetTypes.map(async (type) => {
        try {
          switch (type) {
            case 'PROFIT_TODAY':
              return { type, data: await DashboardEngine.calculateProfitToday() };
            case 'PENDING_ORDERS':
              return { type, data: await DashboardEngine.calculatePendingOrders() };
            case 'STOCK_ALERTS':
              return { type, data: await DashboardEngine.calculateStockAlerts(config?.alerts || {}) };
            default:
              return { type, data: null };
          }
        } catch (err) {
          return { type, error: true, data: null };
        }
      })
    );

    // Build summary
    const profitData = widgetData.find(w => w.type === 'PROFIT_TODAY')?.data;
    const ordersData = widgetData.find(w => w.type === 'PENDING_ORDERS')?.data;
    const stockData = widgetData.find(w => w.type === 'STOCK_ALERTS')?.data;

    return successResponse({
      summary: {
        profitToday: profitData?.grossProfit || 0,
        salesToday: profitData?.totalRevenue || 0,
        pendingOrders: ordersData?.totalPending || 0,
        urgentAlerts: (stockData?.criticalStockCount || 0) + (stockData?.outOfStockCount || 0),
        vsYesterday: profitData?.vsYesterday || 0
      },
      
      widgets: widgetData.map(w => ({
        type: w.type,
        compact: true,
        data: w.data,
        error: w.error
      })),
      
      quickActions: getQuickActions(userRole),
      
      lastUpdated: new Date()
    });

  } catch (error: any) {
    console.error('[ERROR] Mobile dashboard:', error);
    return errorResponse(error.message || 'Server error', 500);
  }
}

function getQuickActions(role: string): Array<{ label: string; action: string; icon: string }> {
  const common = [
    { label: 'New Order', action: 'create_order', icon: 'plus-circle' },
    { label: 'Record Payment', action: 'record_payment', icon: 'credit-card' }
  ];

  switch (role.toLowerCase()) {
    case 'sales':
    case 'jacky':
      return [
        ...common,
        { label: 'Check Stock', action: 'check_stock', icon: 'package' },
        { label: 'Client Lookup', action: 'client_lookup', icon: 'users' }
      ];
    
    case 'operations':
    case 'gilbert':
      return [
        { label: 'Start Packing', action: 'start_packing', icon: 'box' },
        { label: 'Stock Count', action: 'stock_count', icon: 'clipboard' },
        { label: 'Assign Delivery', action: 'assign_delivery', icon: 'truck' }
      ];
    
    case 'finance':
    case 'george':
      return [
        { label: 'Record Expense', action: 'record_expense', icon: 'dollar-sign' },
        { label: 'Bank Recon', action: 'bank_recon', icon: 'landmark' },
        { label: 'Aging Report', action: 'aging_report', icon: 'file-text' }
      ];
    
    default:
      return common;
  }
}
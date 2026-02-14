// app/api/dashboard/configs/default/route.ts
/**
 * CREATE DEFAULT DASHBOARD API
 * 
 * POST /api/dashboard/configs/default
 * Auto-generates role-based default dashboard
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { DashboardConfig, WidgetType } from '@/lib/models/Dashboard';
import { Types } from 'mongoose';

const successResponse = (data: any, message?: string) => 
  NextResponse.json({ success: true, data, message });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   POST /api/dashboard/configs/default
 * @desc    Auto-create default dashboard based on user role
 * @access  Private - Any authenticated user
 * 
 * Creates role-appropriate dashboard:
 * - Sales: Sales widgets, client debt, pending orders
 * - Operations: Stock alerts, packing status, staff activity  
 * - Finance: Profit, cash position, aging receivables
 * - Admin/Owner: All widgets
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const userId = new Types.ObjectId(session.user.id);
    const userRole = session.user.role;

    // Check if user already has a default dashboard
    const existingDefault = await DashboardConfig.findOne({
      owner: userId,
      isDefault: true
    });

    if (existingDefault) {
      return errorResponse('Default dashboard already exists', 409);
    }

    // Generate role-based widget configuration
    const { widgets, alerts } = generateRoleBasedDashboard(userRole);

    const config = await DashboardConfig.create({
      owner: userId,
      name: `${userRole.charAt(0).toUpperCase() + userRole.slice(1)} Dashboard`,
      isDefault: true,
      widgets,
      alerts,
      sharedWith: [],
      theme: 'LIGHT',
      refreshGlobal: 60
    });

    await config.populate('owner', 'firstName lastName email');

    return successResponse(config, 'Default dashboard created successfully');

  } catch (error: any) {
    console.error('[ERROR] Create default dashboard:', error);
    return errorResponse(error.message || 'Server error', 500);
  }
}

// Generate role-appropriate dashboard configuration
function generateRoleBasedDashboard(role: string): { widgets: any[], alerts: any } {
  const baseAlerts = {
    lowStock: 10,
    criticalStock: 5,
    overdueInvoice: 30,
    highValueOrder: 100000,
    negativeCash: true,
    packingDelay: 30,
    exceptionCount: 3
  };

  switch (role.toLowerCase()) {
    case 'sales':
    case 'jacky':
      return {
        widgets: [
          { type: 'SALES_TODAY', position: { x: 0, y: 0, w: 4, h: 2 }, refreshInterval: 60, colorScheme: 'SUCCESS' },
          { type: 'PENDING_ORDERS', position: { x: 4, y: 0, w: 4, h: 2 }, refreshInterval: 30, colorScheme: 'WARNING' },
          { type: 'CLIENT_DEBT', position: { x: 8, y: 0, w: 4, h: 2 }, refreshInterval: 300, colorScheme: 'DANGER' },
          { type: 'TOP_CLIENTS', position: { x: 0, y: 2, w: 6, h: 3 }, refreshInterval: 300 },
          { type: 'MESSAGES_UNREAD', position: { x: 6, y: 2, w: 3, h: 3 }, refreshInterval: 60 },
          { type: 'QUICK_ACTIONS', position: { x: 9, y: 2, w: 3, h: 3 }, refreshInterval: 0 }
        ],
        alerts: baseAlerts
      };

    case 'operations':
    case 'gilbert':
      return {
        widgets: [
          { type: 'STOCK_ALERTS', position: { x: 0, y: 0, w: 4, h: 3 }, refreshInterval: 300, colorScheme: 'WARNING' },
          { type: 'PACKING_STATUS', position: { x: 4, y: 0, w: 4, h: 3 }, refreshInterval: 30 },
          { type: 'STAFF_ACTIVITY', position: { x: 8, y: 0, w: 4, h: 3 }, refreshInterval: 60 },
          { type: 'EXCEPTIONS_ALERT', position: { x: 0, y: 3, w: 6, h: 2 }, refreshInterval: 30, colorScheme: 'DANGER' },
          { type: 'TIME_METRICS', position: { x: 6, y: 3, w: 6, h: 2 }, refreshInterval: 300 }
        ],
        alerts: {
          ...baseAlerts,
          staffIdle: 30,
          errorRate: 5
        }
      };

    case 'finance':
    case 'george':
      return {
        widgets: [
          { type: 'PROFIT_TODAY', position: { x: 0, y: 0, w: 4, h: 2 }, refreshInterval: 60, colorScheme: 'SUCCESS' },
          { type: 'CASH_POSITION', position: { x: 4, y: 0, w: 4, h: 2 }, refreshInterval: 60 },
          { type: 'AGING_RECEIVABLES', position: { x: 8, y: 0, w: 4, h: 2 }, refreshInterval: 300, colorScheme: 'INFO' },
          { type: 'BANK_RECONCILIATION', position: { x: 0, y: 2, w: 6, h: 3 }, refreshInterval: 300 },
          { type: 'DAILY_TARGET', position: { x: 6, y: 2, w: 6, h: 3 }, refreshInterval: 60 }
        ],
        alerts: {
          ...baseAlerts,
          creditLimitWarning: 80,
          largeBalance: 500000
        }
      };

    case 'admin':
    case 'owner':
    default:
      return {
        widgets: [
          { type: 'PROFIT_TODAY', position: { x: 0, y: 0, w: 3, h: 2 }, refreshInterval: 60, colorScheme: 'SUCCESS' },
          { type: 'SALES_CHART', position: { x: 3, y: 0, w: 6, h: 2 }, refreshInterval: 300 },
          { type: 'PENDING_ORDERS', position: { x: 9, y: 0, w: 3, h: 2 }, refreshInterval: 30, colorScheme: 'WARNING' },
          { type: 'STOCK_ALERTS', position: { x: 0, y: 2, w: 4, h: 3 }, refreshInterval: 300 },
          { type: 'STAFF_ACTIVITY', position: { x: 4, y: 2, w: 4, h: 3 }, refreshInterval: 60 },
          { type: 'CLIENT_DEBT', position: { x: 8, y: 2, w: 4, h: 3 }, refreshInterval: 300, colorScheme: 'DANGER' }
        ],
        alerts: baseAlerts
      };
  }
}
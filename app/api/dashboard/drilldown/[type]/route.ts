// app/api/dashboard/drilldown/[type]/route.ts
/**
 * DRILL-DOWN API
 * 
 * GET /api/dashboard/drilldown/:type
 * Get detailed data behind dashboard summaries
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Types } from 'mongoose';

interface RouteParams {
  params: { type: string };
}

const successResponse = (data: any) => 
  NextResponse.json({ success: true, data });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   GET /api/dashboard/drilldown/:type
 * @desc    Get detailed data for drill-down from widgets
 * @access  Private - Any authenticated user
 * 
 * Supported Types:
 * - profit-today → Transaction details
 * - pending-orders → Full order details
 * - client-debt → Specific invoices
 * - stock-alerts → Product details
 * - staff-activity → Time records
 * 
 * Query Parameters:
 * - dateRange: TODAY | WEEK | MONTH
 * - staffId: Filter by staff
 * - status: Filter by status
 * - limit: number (default: 100)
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
    
    const limit = Math.min(parseInt(searchParams.get('limit') || '100'), 500);
    const dateRange = searchParams.get('dateRange') || 'TODAY';

    // Calculate date range
    const dates = getDateRange(dateRange);

    let data: any;

    switch (type) {
      case 'profit-today':
      case 'profit':
        data = await getProfitDetails(dates, limit);
        break;

      case 'pending-orders':
      case 'orders':
        data = await getPendingOrdersDetails(searchParams, limit);
        break;

      case 'client-debt':
      case 'debt':
        data = await getClientDebtDetails(searchParams, limit);
        break;

      case 'stock-alerts':
      case 'stock':
        data = await getStockAlertDetails(searchParams, limit);
        break;

      case 'staff-activity':
      case 'staff':
        data = await getStaffActivityDetails(searchParams, dates, limit);
        break;

      case 'overdue-invoices':
        data = await getOverdueInvoiceDetails(searchParams, limit);
        break;

      default:
        return errorResponse(`Unknown drill-down type: ${type}`, 400);
    }

    return successResponse({
      type,
      dateRange,
      filters: Object.fromEntries(searchParams.entries()),
      data,
      generatedAt: new Date()
    });

  } catch (error: any) {
    console.error(`[ERROR] Drill-down ${params.type}:`, error);
    return errorResponse(error.message || 'Server error', 500);
  }
}

// Helper functions for drill-down data

async function getProfitDetails(dates: any, limit: number) {
  const FinancialDocument = (await import('@/lib/models/FinancialDocument')).default;
  
  const [cashSales, invoicePayments, expenses] = await Promise.all([
    // Cash sales details
    FinancialDocument.find({
      documentType: 'CASH_SALE',
      issueDate: { $gte: dates.start, $lt: dates.end },
      status: { $nin: ['CANCELLED', 'DRAFT'] }
    })
    .populate('client.clientId', 'name')
    .sort({ issueDate: -1 })
    .limit(limit)
    .lean(),

    // Invoice payment details
    FinancialDocument.find({
      documentType: 'INVOICE',
      status: { $nin: ['CANCELLED', 'DRAFT'] },
      'payments.receivedAt': { $gte: dates.start, $lt: dates.end }
    })
    .populate('client.clientId', 'name')
    .sort({ issueDate: -1 })
    .limit(limit)
    .lean(),

    // Expenses (if you have an Expense model)
    [] // Placeholder
  ]);

  return {
    cashSales: cashSales.map((doc: any) => ({
      documentNumber: doc.documentNumber,
      clientName: doc.client?.clientId?.name || 'Walk-in',
      amount: doc.total,
      items: doc.items?.length || 0,
      time: doc.issueDate
    })),
    
    invoicePayments: invoicePayments.map((doc: any) => ({
      documentNumber: doc.documentNumber,
      clientName: doc.client?.clientId?.name || 'Unknown',
      invoiceTotal: doc.total,
      balanceDue: doc.balanceDue,
      paymentsToday: doc.payments?.filter((p: any) => 
        new Date(p.receivedAt) >= dates.start && new Date(p.receivedAt) < dates.end
      ) || [],
      time: doc.issueDate
    })),
    
    expenses: expenses,
    
    summary: {
      totalCashSales: cashSales.reduce((sum: number, d: any) => sum + d.total, 0),
      totalInvoicePayments: invoicePayments.reduce((sum: number, d: any) => {
        const todayPayments = d.payments?.filter((p: any) => 
          new Date(p.receivedAt) >= dates.start && new Date(p.receivedAt) < dates.end
        ) || [];
        return sum + todayPayments.reduce((s: number, p: any) => s + p.amount, 0);
      }, 0),
      totalExpenses: 0
    }
  };
}

async function getPendingOrdersDetails(searchParams: URLSearchParams, limit: number) {
  const Order = (await import('@/lib/models/Order')).default;
  
  const query: any = {
    status: { $in: ['DRAFT', 'CONFIRMED', 'PACKING', 'PACKED'] }
  };

  if (searchParams.get('status')) {
    query.status = searchParams.get('status');
  }

  if (searchParams.get('clientId')) {
    query.client = new Types.ObjectId(searchParams.get('clientId')!);
  }

  const orders = await Order.find(query)
    .populate('client', 'name phone email')
    .populate('createdBy', 'firstName lastName')
    .sort({ promisedDeliveryDate: 1, createdAt: -1 })
    .limit(limit)
    .lean();

  return orders.map((order: any) => ({
    orderId: order._id,
    orderNumber: order.orderNumber,
    clientName: order.client?.name,
    clientPhone: order.client?.phone,
    total: order.total,
    status: order.status,
    items: order.items?.length || 0,
    promisedDelivery: order.promisedDeliveryDate,
    createdAt: order.createdAt,
    createdBy: `${order.createdBy?.firstName || ''} ${order.createdBy?.lastName || ''}`.trim(),
    urgency: calculateUrgency(order.promisedDeliveryDate)
  }));
}

async function getClientDebtDetails(searchParams: URLSearchParams, limit: number) {
  const Client = (await import('@/lib/models/Client')).default;
  const FinancialDocument = (await import('@/lib/models/FinancialDocument')).default;
  
  const clientId = searchParams.get('clientId');
  
  let clients: any[];
  
  if (clientId) {
    const client = await Client.findById(clientId);
    clients = client ? [client] : [];
  } else {
    clients = await Client.find({ 'account.balanceDue': { $gt: 0 } })
      .sort({ 'account.balanceDue': -1 })
      .limit(limit)
      .lean();
  }

  // Get invoice details for each client
  const clientDetails = await Promise.all(
    clients.map(async (client: any) => {
      const invoices = await FinancialDocument.find({
        'client.clientId': client._id,
        documentType: 'INVOICE',
        status: { $nin: ['PAID', 'CANCELLED', 'DRAFT'] }
      }).sort({ dueDate: 1 }).lean();

      const now = new Date();
      
      return {
        clientId: client._id,
        clientName: client.name,
        totalDue: client.account?.balanceDue || 0,
        creditLimit: client.account?.creditLimit || 0,
        creditUsed: client.account?.creditUsed || 0,
        paymentTerms: client.paymentTerms,
        invoices: invoices.map((inv: any) => ({
          documentNumber: inv.documentNumber,
          issueDate: inv.issueDate,
          dueDate: inv.dueDate,
          total: inv.total,
          balanceDue: inv.balanceDue,
          daysOverdue: inv.dueDate ? Math.max(0, Math.floor((now.getTime() - new Date(inv.dueDate).getTime()) / (1000 * 60 * 60 * 24))) : 0,
          status: inv.status
        })),
        oldestInvoice: client.account?.oldestUnpaidInvoice,
        riskLevel: client.flags?.isSlowPayer ? 'HIGH' : 
                   (client.account?.balanceDue > 100000 ? 'MEDIUM' : 'LOW')
      };
    })
  );

  return clientDetails;
}

async function getStockAlertDetails(searchParams: URLSearchParams, limit: number) {
  const Product = (await import('@/lib/models/Product')).default;
  
  const threshold = parseInt(searchParams.get('threshold') || '10');
  
  const products = await Product.find({
    isActive: true,
    stockQuantity: { $lte: threshold }
  })
  .sort({ stockQuantity: 1 })
  .limit(limit)
  .lean();

  return products.map((p: any) => ({
    sku: p.sku,
    name: p.name,
    category: p.category,
    currentStock: p.stockQuantity,
    reorderLevel: p.reorderLevel,
    reorderQuantity: p.reorderQuantity,
    unitCost: p.costPrice,
    unitPrice: p.sellingPrice,
    supplier: p.supplier,
    lastRestocked: p.lastRestocked,
    status: p.stockQuantity === 0 ? 'OUT_OF_STOCK' : 
            p.stockQuantity <= 5 ? 'CRITICAL' : 'LOW'
  }));
}

async function getStaffActivityDetails(searchParams: URLSearchParams, dates: any, limit: number) {
  const TimeRecord = (await import('@/lib/models/TimeRecord')).TimeRecord;
  const Staff = (await import('@/lib/models/Staff')).default;
  
  const staffId = searchParams.get('staffId');
  
  let query: any = {
    startedAt: { $gte: dates.start, $lt: dates.end }
  };
  
  if (staffId) {
    query.staff = new Types.ObjectId(staffId);
  }

  const records = await TimeRecord.find(query)
    .populate('staff', 'firstName lastName role')
    .sort({ startedAt: -1 })
    .limit(limit)
    .lean();

  // Group by staff
  const byStaff: any = {};
  
  records.forEach((record: any) => {
    const staffKey = record.staff?._id?.toString() || 'unknown';
    
    if (!byStaff[staffKey]) {
      byStaff[staffKey] = {
        staffId: record.staff?._id,
        staffName: `${record.staff?.firstName || ''} ${record.staff?.lastName || ''}`.trim(),
        role: record.staff?.role,
        tasks: []
      };
    }
    
    byStaff[staffKey].tasks.push({
      taskType: record.taskType,
      description: record.description,
      startedAt: record.startedAt,
      completedAt: record.completedAt,
      duration: record.duration,
      outcome: record.outcome,
      efficiency: record.efficiency
    });
  });

  return Object.values(byStaff);
}

async function getOverdueInvoiceDetails(searchParams: URLSearchParams, limit: number) {
  const FinancialDocument = (await import('@/lib/models/FinancialDocument')).default;
  
  const now = new Date();
  const agingBucket = searchParams.get('aging'); // '1-30', '31-60', '61-90', '90plus'
  
  let dateFilter: any = { $lt: now };
  
  if (agingBucket) {
    const daysMap: any = {
      '1-30': { $gte: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000) },
      '31-60': { 
        $gte: new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000),
        $lt: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)
      },
      '61-90': {
        $gte: new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000),
        $lt: new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000)
      },
      '90plus': { $lt: new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000) }
    };
    
    if (daysMap[agingBucket]) {
      dateFilter = { ...dateFilter, ...daysMap[agingBucket] };
    }
  }

  const invoices = await FinancialDocument.find({
    documentType: 'INVOICE',
    status: { $nin: ['PAID', 'CANCELLED', 'DRAFT'] },
    dueDate: dateFilter
  })
  .populate('client.clientId', 'name phone email')
  .sort({ dueDate: 1 })
  .limit(limit)
  .lean();

  return invoices.map((inv: any) => ({
    documentNumber: inv.documentNumber,
    clientName: inv.client?.clientId?.name,
    clientPhone: inv.client?.clientId?.phone,
    issueDate: inv.issueDate,
    dueDate: inv.dueDate,
    total: inv.total,
    balanceDue: inv.balanceDue,
    daysOverdue: Math.floor((now.getTime() - new Date(inv.dueDate!).getTime()) / (1000 * 60 * 60 * 24)),
    status: inv.status,
    payments: inv.payments?.length || 0
  }));
}

// Helper functions
function getDateRange(range: string): { start: Date; end: Date } {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  
  switch (range) {
    case 'TODAY':
      return {
        start: today,
        end: new Date(today.getTime() + 24 * 60 * 60 * 1000)
      };
    case 'WEEK':
      const weekStart = new Date(today.getTime() - today.getDay() * 24 * 60 * 60 * 1000);
      return {
        start: weekStart,
        end: new Date(weekStart.getTime() + 7 * 24 * 60 * 60 * 1000)
      };
    case 'MONTH':
      const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
      return {
        start: monthStart,
        end: new Date(today.getFullYear(), today.getMonth() + 1, 1)
      };
    default:
      return { start: today, end: new Date(today.getTime() + 24 * 60 * 60 * 1000) };
  }
}

function calculateUrgency(promisedDate: Date | undefined): string {
  if (!promisedDate) return 'NORMAL';
  
  const now = new Date();
  const hoursRemaining = (new Date(promisedDate).getTime() - now.getTime()) / (1000 * 60 * 60);
  
  if (hoursRemaining < 0) return 'OVERDUE';
  if (hoursRemaining < 4) return 'CRITICAL';
  if (hoursRemaining < 24) return 'URGENT';
  return 'NORMAL';
}
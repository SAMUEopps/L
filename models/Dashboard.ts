// ============================================================================
// DASHBOARD MODULE
// ============================================================================
// Core Purpose: Real-time business visibility without manual calculation
// Philosophy: Don't store data—surface it. Live aggregations from all modules.
// Interconnections:
//   - Aggregates from Orders, Documents, Products, Staff, Time Management
//   - Triggers alerts based on configurable thresholds
//   - Provides drill-down capability to source data
//   - Role-based views (Jacky sees sales, George sees cash, Gilbert sees ops)
// ============================================================================

import mongoose, { Schema, Document, Types } from 'mongoose';

// ----------------------------------------------------------------------------
// TYPE DEFINITIONS
// ----------------------------------------------------------------------------

/**
 * Dashboard widget types
 */
export type WidgetType = 
  | 'PROFIT_TODAY'
  | 'PROFIT_CHART'
  | 'SALES_TODAY'
  | 'SALES_CHART'
  | 'REVENUE_BY_CATEGORY'
  | 'PENDING_ORDERS'
  | 'ORDERS_QUEUE'
  | 'PACKING_STATUS'
  | 'DELIVERY_STATUS'
  | 'STOCK_ALERTS'
  | 'LOW_STOCK_ITEMS'
  | 'STAFF_ACTIVITY'
  | 'STAFF_PERFORMANCE'
  | 'CLIENT_DEBT'
  | 'AGING_RECEIVABLES'
  | 'TOP_CLIENTS'
  | 'PENDING_APPROVALS'
  | 'EXCEPTIONS_ALERT'
  | 'TIME_METRICS'
  | 'MESSAGES_UNREAD'
  | 'RECENT_ACTIVITY'
  | 'QUICK_ACTIONS'
  | 'CASH_POSITION'
  | 'BANK_RECONCILIATION'
  | 'DAILY_TARGET'
  | 'WEEKLY_COMPARISON'
  | 'NOTIFICATIONS';

/**
 * Widget size and position
 */
export interface IWidgetPosition {
  x: number;      // Grid column (0-11)
  y: number;      // Grid row
  w: number;      // Width in columns
  h: number;      // Height in rows
}

/**
 * Individual widget configuration
 */
export interface IWidgetConfig {
  type: WidgetType;
  position: IWidgetPosition;
  title?: string;           // Custom title override
  refreshInterval: number;  // Seconds (minimum 30)
  filters?: {               // Widget-specific filters
    dateRange?: 'TODAY' | 'WEEK' | 'MONTH' | 'QUARTER' | 'YEAR';
    staffId?: Types.ObjectId;
    category?: string;
    status?: string[];
    limit?: number;
  };
  colorScheme?: 'DEFAULT' | 'SUCCESS' | 'WARNING' | 'DANGER' | 'INFO';
  showChart?: boolean;      // For data widgets
  drillDownEnabled?: boolean;
}

/**
 * Alert threshold configuration
 */
export interface IAlertThresholds {
  // Stock alerts
  lowStock: number;                    // Units remaining
  criticalStock: number;               // Urgent reorder level
  stockAlertCategories?: string[];     // Which categories to monitor
  
  // Financial alerts
  overdueInvoice: number;              // Days past due
  highValueOrder: number;              // Requires approval
  negativeCash: boolean;               // Alert if cash position < 0
  creditLimitWarning: number;          // Percentage of limit (80%)
  
  // Operational alerts
  packingDelay: number;                // Minutes past deadline
  deliveryOverdue: number;             // Hours past promise
  exceptionCount: number;              // Unresolved exceptions
  
  // Staff alerts
  staffIdle: number;                   // Minutes without activity
  errorRate: number;                   // Percentage (5%)
  
  // Client alerts
  clientComplaint: boolean;            // Any new complaint
  largeBalance: number;                // KSh amount
}

/**
 * Dashboard sharing permissions
 */
export interface ISharedAccess {
  staffId: Types.ObjectId;
  widgets: WidgetType[];      // Which widgets they see
  canConfigure: boolean;      // Can they modify layout?
  alertLevel: 'ALL' | 'RELEVANT' | 'NONE';
}

/**
 * Dashboard configuration document
 */
export interface IDashboardConfig extends Document {
  owner: Types.ObjectId;              // Primary owner (her)
  name: string;                       // "Main Dashboard", "Sales View"
  isDefault: boolean;                 // Load this by default
  
  widgets: IWidgetConfig[];
  alerts: IAlertThresholds;
  sharedWith: ISharedAccess[];
  
  theme: 'LIGHT' | 'DARK' | 'AUTO';
  refreshGlobal: number;              // Default refresh interval
  
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Cached aggregation result (optional, for performance)
 */
export interface IDashboardCache extends Document {
  widgetType: WidgetType;
  cacheKey: string;                   // Composite key for filters
  data: any;
  calculatedAt: Date;
  expiresAt: Date;
  refreshCount: number;
}

/**
 * Real-time alert notification
 */
export interface IDashboardAlert extends Document {
  type: 'STOCK' | 'FINANCIAL' | 'OPERATIONAL' | 'STAFF' | 'CLIENT';
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  title: string;
  message: string;
  
  sourceWidget: WidgetType;
  relatedEntity?: {
    type: 'ORDER' | 'INVOICE' | 'PRODUCT' | 'CLIENT' | 'STAFF';
    id: Types.ObjectId;
    number?: string;
  };
  
  acknowledged: boolean;
  acknowledgedBy?: Types.ObjectId;
  acknowledgedAt?: Date;
  
  autoResolved: boolean;
  resolvedAt?: Date;
  
  createdAt: Date;
  expiresAt?: Date;
}

/**
 * Widget data structures (returned by aggregation engine)
 */

export interface IProfitTodayData {
  totalRevenue: number;
  totalCost: number;
  grossProfit: number;
  grossMargin: number;
  targetProfit: number;
  vsYesterday: number;        // Percentage change
  
  breakdown: {
    cashSales: number;
    invoicePayments: number;
    otherIncome: number;
    costOfGoods: number;
    operatingExpenses: number;
  };
  
  hourlyTrend: Array<{
    hour: number;
    revenue: number;
    profit: number;
  }>;
}

export interface ISalesData {
  today: {
    amount: number;
    count: number;
    vsYesterday: number;
    vsTarget: number;
  };
  thisWeek: {
    amount: number;
    count: number;
    vsLastWeek: number;
  };
  thisMonth: {
    amount: number;
    count: number;
    vsLastMonth: number;
  };
  
  byCategory: Array<{
    category: string;
    amount: number;
    percentage: number;
    growth: number;
  }>;
  
  topProducts: Array<{
    sku: string;
    name: string;
    quantity: number;
    revenue: number;
  }>;
}

export interface IPendingOrdersData {
  totalPending: number;
  totalValue: number;
  
  byStatus: Array<{
    status: string;
    count: number;
    value: number;
  }>;
  
  urgent: Array<{
    orderId: string;
    orderNumber: string;
    clientName: string;
    total: number;
    deadline: Date;
    minutesRemaining: number;
  }>;
  
  requiringApproval: Array<{
    orderId: string;
    orderNumber: string;
    clientName: string;
    total: number;
    waitingSince: Date;
    waitingMinutes: number;
  }>;
}

export interface IPackingStatusData {
  activeTasks: number;
  queuedTasks: number;
  exceptionTasks: number;
  
  byStage: Array<{
    stage: string;
    count: number;
    avgTime: number;
  }>;
  
  todayCompleted: number;
  todayAccuracy: number;
  avgPackingTime: number;
  
  urgentTasks: Array<{
    taskId: string;
    orderNumber: string;
    priority: string;
    deadline: Date;
    currentStage: string;
    assignedTo: string;
  }>;
}

export interface IStockAlertData {
  lowStockCount: number;
  criticalStockCount: number;
  outOfStockCount: number;
  
  items: Array<{
    sku: string;
    name: string;
    category: string;
    currentStock: number;
    reorderLevel: number;
    suggestedOrder: number;
    lastSold: Date;
    velocity: string;       // 'HIGH', 'MEDIUM', 'LOW'
  }>;
  
  byCategory: Array<{
    category: string;
    lowCount: number;
  }>;
}

export interface IStaffActivityData {
  totalStaff: number;
  activeNow: number;
  onBreak: number;
  idle: number;
  
  todayStats: Array<{
    staffId: Types.ObjectId;
    name: string;
    role: string;
    tasksCompleted: number;
    hoursActive: number;
    efficiency: number;
    currentTask?: string;
  }>;
  
  performance: {
    topPerformer: string;
    needsAttention: string[];
    teamAverage: number;
  };
}

export interface IClientDebtData {
  totalReceivables: number;
  totalOverdue: number;
  overduePercentage: number;
  
  aging: Array<{
    bucket: string;         // 'Current', '1-30', '31-60', '61-90', '90+'
    amount: number;
    count: number;
    percentage: number;
  }>;
  
  topDebtors: Array<{
    clientId: Types.ObjectId;
    clientName: string;
    totalDue: number;
    overdueAmount: number;
    oldestInvoice: Date;
    daysOverdue: number;
    riskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
  }>;
  
  recentPayments: Array<{
    clientName: string;
    amount: number;
    date: Date;
  }>;
}

export interface ITimeMetricsData {
  avgOrderProcessing: number;     // Minutes
  avgPackingTime: number;
  avgDeliveryTime: number;
  
  today: {
    totalTasks: number;
    completedOnTime: number;
    delayed: number;
    exceptions: number;
  };
  
  trends: Array<{
    date: string;
    avgTime: number;
    target: number;
  }>;
  
  bottlenecks: Array<{
    stage: string;
    avgDelay: number;
    frequency: number;
  }>;
}

// ----------------------------------------------------------------------------
// SCHEMA DEFINITIONS
// ----------------------------------------------------------------------------

const WidgetPositionSchema = new Schema<IWidgetPosition>({
  x: { type: Number, required: true, min: 0, max: 11 },
  y: { type: Number, required: true, min: 0 },
  w: { type: Number, required: true, min: 1, max: 12 },
  h: { type: Number, required: true, min: 1, max: 12 }
}, { _id: false });

const WidgetConfigSchema = new Schema<IWidgetConfig>({
  type: {
    type: String,
    enum: [
      'PROFIT_TODAY', 'PROFIT_CHART', 'SALES_TODAY', 'SALES_CHART',
      'REVENUE_BY_CATEGORY', 'PENDING_ORDERS', 'ORDERS_QUEUE',
      'PACKING_STATUS', 'DELIVERY_STATUS', 'STOCK_ALERTS', 'LOW_STOCK_ITEMS',
      'STAFF_ACTIVITY', 'STAFF_PERFORMANCE', 'CLIENT_DEBT', 'AGING_RECEIVABLES',
      'TOP_CLIENTS', 'PENDING_APPROVALS', 'EXCEPTIONS_ALERT', 'TIME_METRICS',
      'MESSAGES_UNREAD', 'RECENT_ACTIVITY', 'QUICK_ACTIONS', 'CASH_POSITION',
      'BANK_RECONCILIATION', 'DAILY_TARGET', 'WEEKLY_COMPARISON', 'NOTIFICATIONS'
    ],
    required: true
  },
  position: {
    type: WidgetPositionSchema,
    required: true
  },
  title: String,
  refreshInterval: {
    type: Number,
    default: 60,
    min: 30
  },
  filters: {
    dateRange: {
      type: String,
      enum: ['TODAY', 'WEEK', 'MONTH', 'QUARTER', 'YEAR']
    },
    staffId: Schema.Types.ObjectId,
    category: String,
    status: [String],
    limit: Number
  },
  colorScheme: {
    type: String,
    enum: ['DEFAULT', 'SUCCESS', 'WARNING', 'DANGER', 'INFO'],
    default: 'DEFAULT'
  },
  showChart: {
    type: Boolean,
    default: true
  },
  drillDownEnabled: {
    type: Boolean,
    default: true
  }
}, { _id: true });

const AlertThresholdsSchema = new Schema<IAlertThresholds>({
  lowStock: {
    type: Number,
    default: 10
  },
  criticalStock: {
    type: Number,
    default: 5
  },
  stockAlertCategories: [String],
  
  overdueInvoice: {
    type: Number,
    default: 30
  },
  highValueOrder: {
    type: Number,
    default: 100000
  },
  negativeCash: {
    type: Boolean,
    default: true
  },
  creditLimitWarning: {
    type: Number,
    default: 80
  },
  
  packingDelay: {
    type: Number,
    default: 30
  },
  deliveryOverdue: {
    type: Number,
    default: 4
  },
  exceptionCount: {
    type: Number,
    default: 3
  },
  
  staffIdle: {
    type: Number,
    default: 30
  },
  errorRate: {
    type: Number,
    default: 5
  },
  
  clientComplaint: {
    type: Boolean,
    default: true
  },
  largeBalance: {
    type: Number,
    default: 500000
  }
}, { _id: false });

const SharedAccessSchema = new Schema<ISharedAccess>({
  staffId: {
    type: Schema.Types.ObjectId,
    ref: 'Staff',
    required: true
  },
  widgets: [{
    type: String,
    enum: [
      'PROFIT_TODAY', 'PROFIT_CHART', 'SALES_TODAY', 'SALES_CHART',
      'REVENUE_BY_CATEGORY', 'PENDING_ORDERS', 'ORDERS_QUEUE',
      'PACKING_STATUS', 'DELIVERY_STATUS', 'STOCK_ALERTS', 'LOW_STOCK_ITEMS',
      'STAFF_ACTIVITY', 'STAFF_PERFORMANCE', 'CLIENT_DEBT', 'AGING_RECEIVABLES',
      'TOP_CLIENTS', 'PENDING_APPROVALS', 'EXCEPTIONS_ALERT', 'TIME_METRICS',
      'MESSAGES_UNREAD', 'RECENT_ACTIVITY', 'QUICK_ACTIONS', 'CASH_POSITION',
      'BANK_RECONCILIATION', 'DAILY_TARGET', 'WEEKLY_COMPARISON', 'NOTIFICATIONS'
    ]
  }],
  canConfigure: {
    type: Boolean,
    default: false
  },
  alertLevel: {
    type: String,
    enum: ['ALL', 'RELEVANT', 'NONE'],
    default: 'RELEVANT'
  }
}, { _id: true });

// ----------------------------------------------------------------------------
// DASHBOARD CONFIG SCHEMA
// ----------------------------------------------------------------------------

const DashboardConfigSchema = new Schema<IDashboardConfig>({
  owner: {
    type: Schema.Types.ObjectId,
    ref: 'Staff',
    required: true,
    index: true
  },
  
  name: {
    type: String,
    required: true,
    default: 'Main Dashboard'
  },
  
  isDefault: {
    type: Boolean,
    default: false
  },
  
  widgets: [WidgetConfigSchema],
  
  alerts: {
    type: AlertThresholdsSchema,
    default: () => ({})
  },
  
  sharedWith: [SharedAccessSchema],
  
  theme: {
    type: String,
    enum: ['LIGHT', 'DARK', 'AUTO'],
    default: 'LIGHT'
  },
  
  refreshGlobal: {
    type: Number,
    default: 60,
    min: 30
  }

}, {
  timestamps: true
});

// ----------------------------------------------------------------------------
// DASHBOARD CACHE SCHEMA
// ----------------------------------------------------------------------------

const DashboardCacheSchema = new Schema<IDashboardCache>({
  widgetType: {
    type: String,
    required: true
  },
  cacheKey: {
    type: String,
    required: true
  },
  data: {
    type: Schema.Types.Mixed,
    required: true
  },
  calculatedAt: {
    type: Date,
    default: Date.now
  },
  expiresAt: {
    type: Date,
    required: true
  },
  refreshCount: {
    type: Number,
    default: 0
  }
}, {
  timestamps: true
});

DashboardCacheSchema.index({ widgetType: 1, cacheKey: 1 });
DashboardCacheSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

// ----------------------------------------------------------------------------
// DASHBOARD ALERT SCHEMA
// ----------------------------------------------------------------------------

const DashboardAlertSchema = new Schema<IDashboardAlert>({
  type: {
    type: String,
    enum: ['STOCK', 'FINANCIAL', 'OPERATIONAL', 'STAFF', 'CLIENT'],
    required: true,
    index: true
  },
  
  severity: {
    type: String,
    enum: ['INFO', 'WARNING', 'CRITICAL'],
    required: true,
    index: true
  },
  
  title: {
    type: String,
    required: true
  },
  
  message: {
    type: String,
    required: true
  },
  
  sourceWidget: {
    type: String,
    required: true
  },
  
  relatedEntity: {
    type: {
      type: String,
      enum: ['ORDER', 'INVOICE', 'PRODUCT', 'CLIENT', 'STAFF']
    },
    id: Schema.Types.ObjectId,
    number: String
  },
  
  acknowledged: {
    type: Boolean,
    default: false,
    index: true
  },
  
  acknowledgedBy: {
    type: Schema.Types.ObjectId,
    ref: 'Staff'
  },
  
  acknowledgedAt: Date,
  
  autoResolved: {
    type: Boolean,
    default: false
  },
  
  resolvedAt: Date,
  
  expiresAt: Date

}, {
  timestamps: true
});

DashboardAlertSchema.index({ type: 1, severity: 1, createdAt: -1 });
DashboardAlertSchema.index({ acknowledged: 1, createdAt: -1 });

// ----------------------------------------------------------------------------
// AGGREGATION ENGINE
// ----------------------------------------------------------------------------

/**
 * Dashboard Aggregation Engine
 * Real-time calculations from all modules
 */
export class DashboardEngine {
  
  /**
   * Calculate profit for today
   */
  static async calculateProfitToday(): Promise<IProfitTodayData> {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    
    // Revenue: Cash sales + Invoice payments received today
    const FinancialDocument = mongoose.model('FinancialDocument');
    
    const cashSalesToday = await FinancialDocument.aggregate([
      {
        $match: {
          documentType: 'CASH_SALE',
          issueDate: { $gte: today, $lt: tomorrow },
          status: { $nin: ['CANCELLED', 'DRAFT'] }
        }
      },
      { $group: { _id: null, total: { $sum: '$total' } } }
    ]);
    
    const invoicePaymentsToday = await FinancialDocument.aggregate([
      {
        $match: {
          documentType: 'INVOICE',
          'payments.receivedAt': { $gte: today, $lt: tomorrow }
        }
      },
      { $unwind: '$payments' },
      {
        $match: {
          'payments.receivedAt': { $gte: today, $lt: tomorrow }
        }
      },
      { $group: { _id: null, total: { $sum: '$payments.amount' } } }
    ]);
    
    const revenue = (cashSalesToday[0]?.total || 0) + (invoicePaymentsToday[0]?.total || 0);
    
    // Cost of goods sold (simplified - would need inventory tracking)
    const Order = mongoose.model('Order');
    const ordersToday = await Order.find({
      orderDate: { $gte: today, $lt: tomorrow },
      status: { $nin: ['CANCELLED', 'DRAFT'] }
    });
    
    // Estimate COGS as 60% of revenue (would be actual from Product.costPrice)
    const costOfGoods = revenue * 0.6;
    
    // Operating expenses (would query Expense model)
    const operatingExpenses = 0; // Placeholder
    
    const grossProfit = revenue - costOfGoods - operatingExpenses;
    const grossMargin = revenue > 0 ? (grossProfit / revenue) * 100 : 0;
    
    // Compare to yesterday
    const yesterdayRevenue = await this.getRevenueForDate(yesterday);
    const vsYesterday = yesterdayRevenue > 0 ? ((revenue - yesterdayRevenue) / yesterdayRevenue) * 100 : 0;
    
    // Hourly trend
    const hourlyTrend = await this.getHourlyTrend(today, tomorrow);
    
    return {
      totalRevenue: Math.round(revenue),
      totalCost: Math.round(costOfGoods + operatingExpenses),
      grossProfit: Math.round(grossProfit),
      grossMargin: Math.round(grossMargin * 100) / 100,
      targetProfit: 50000, // Configurable
      vsYesterday: Math.round(vsYesterday * 100) / 100,
      breakdown: {
        cashSales: Math.round(cashSalesToday[0]?.total || 0),
        invoicePayments: Math.round(invoicePaymentsToday[0]?.total || 0),
        otherIncome: 0,
        costOfGoods: Math.round(costOfGoods),
        operatingExpenses: Math.round(operatingExpenses)
      },
      hourlyTrend
    };
  }
  
  /**
   * Calculate sales metrics
   */
  static async calculateSalesData(dateRange: 'TODAY' | 'WEEK' | 'MONTH' = 'TODAY'): Promise<ISalesData> {
    const ranges = this.getDateRanges(dateRange);
    
    const FinancialDocument = mongoose.model('FinancialDocument');
    
    // Today's sales
    const todaySales = await FinancialDocument.aggregate([
      {
        $match: {
          issueDate: { $gte: ranges.today.start, $lt: ranges.today.end },
          documentType: { $in: ['INVOICE', 'CASH_SALE'] },
          status: { $nin: ['CANCELLED', 'DRAFT'] }
        }
      },
      {
        $group: {
          _id: null,
          amount: { $sum: '$total' },
          count: { $sum: 1 }
        }
      }
    ]);
    
    // This week
    const weekSales = await FinancialDocument.aggregate([
      {
        $match: {
          issueDate: { $gte: ranges.thisWeek.start, $lt: ranges.thisWeek.end },
          documentType: { $in: ['INVOICE', 'CASH_SALE'] },
          status: { $nin: ['CANCELLED', 'DRAFT'] }
        }
      },
      {
        $group: {
          _id: null,
          amount: { $sum: '$total' },
          count: { $sum: 1 }
        }
      }
    ]);
    
    // By category (from order items)
    const Order = mongoose.model('Order');
    const categorySales = await Order.aggregate([
      {
        $match: {
          orderDate: { $gte: ranges.today.start, $lt: ranges.today.end },
          status: { $nin: ['CANCELLED', 'DRAFT'] }
        }
      },
      { $unwind: '$items' },
      {
        $group: {
          _id: '$items.category',
          amount: { $sum: '$items.total' },
          quantity: { $sum: '$items.quantity' }
        }
      },
      { $sort: { amount: -1 } }
    ]);
    
    const totalAmount = categorySales.reduce((sum, c) => sum + c.amount, 0);
    
    return {
      today: {
        amount: Math.round(todaySales[0]?.amount || 0),
        count: todaySales[0]?.count || 0,
        vsYesterday: 0, // Calculate separately
        vsTarget: 0
      },
      thisWeek: {
        amount: Math.round(weekSales[0]?.amount || 0),
        count: weekSales[0]?.count || 0,
        vsLastWeek: 0
      },
      thisMonth: {
        amount: 0,
        count: 0,
        vsLastMonth: 0
      },
      byCategory: categorySales.map(c => ({
        category: c._id || 'Uncategorized',
        amount: Math.round(c.amount),
        percentage: totalAmount > 0 ? Math.round((c.amount / totalAmount) * 100) : 0,
        growth: 0
      })),
      topProducts: [] // Would aggregate from Order.items
    };
  }
  
  /**
   * Get pending orders status
   */
  static async calculatePendingOrders(): Promise<IPendingOrdersData> {
    const Order = mongoose.model('Order');
    
    const now = new Date();
    
    // All pending orders
    const pending = await Order.find({
      status: { $in: ['DRAFT', 'CONFIRMED', 'PACKING', 'PACKED'] }
    }).populate('client', 'name');
    
    const byStatus = pending.reduce((acc, order) => {
      acc[order.status] = (acc[order.status] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);
    
    // Urgent (deadline within 4 hours)
    const urgent = pending
      .filter(o => o.promisedDeliveryDate && o.promisedDeliveryDate < new Date(now.getTime() + 4 * 60 * 60 * 1000))
      .map(o => ({
        orderId: o._id.toString(),
        orderNumber: o.orderNumber,
        clientName: (o.client as any)?.name || 'Unknown',
        total: o.total,
        deadline: o.promisedDeliveryDate!,
        minutesRemaining: Math.ceil((o.promisedDeliveryDate!.getTime() - now.getTime()) / 60000)
      }));
    
    // Requiring approval
    const requiringApproval = pending
      .filter(o => o.status === 'DRAFT' && o.total > 50000) // Threshold
      .map(o => ({
        orderId: o._id.toString(),
        orderNumber: o.orderNumber,
        clientName: (o.client as any)?.name || 'Unknown',
        total: o.total,
        waitingSince: o.createdAt,
        waitingMinutes: Math.ceil((now.getTime() - o.createdAt.getTime()) / 60000)
      }));
    
    return {
      totalPending: pending.length,
      totalValue: pending.reduce((sum, o) => sum + o.total, 0),
      byStatus: Object.entries(byStatus).map(([status, count]) => ({
        status,
        count,
        value: pending.filter(o => o.status === status).reduce((sum, o) => sum + o.total, 0)
      })),
      urgent,
      requiringApproval
    };
  }
  
  /**
   * Get packing status
   */
  static async calculatePackingStatus(): Promise<IPackingStatusData> {
    const PackagingTask = mongoose.model('PackagingTask');
    
    const active = await PackagingTask.find({
      overallStatus: { $nin: ['DELIVERED', 'EXCEPTION'] }
    }).populate('assignedTo', 'firstName lastName').populate('order', 'orderNumber');
    
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    
    const todayCompleted = await PackagingTask.countDocuments({
      overallStatus: 'DELIVERED',
      completedAt: { $gte: today }
    });
    
    const completedTasks = await PackagingTask.find({
      overallStatus: 'DELIVERED',
      completedAt: { $gte: today }
    });
    
    const avgAccuracy = completedTasks.length > 0
      ? completedTasks.reduce((sum, t) => sum + (t.quality.accuracyScore || 100), 0) / completedTasks.length
      : 100;
    
    const avgTime = completedTasks.length > 0
      ? completedTasks.reduce((sum, t) => sum + (t.quality.packingTimeMinutes || 0), 0) / completedTasks.length
      : 0;
    
    return {
      activeTasks: active.filter(a => a.overallStatus !== 'QUEUED').length,
      queuedTasks: active.filter(a => a.overallStatus === 'QUEUED').length,
      exceptionTasks: active.filter(a => a.overallStatus === 'EXCEPTION').length,
      
      byStage: [
        { stage: 'Preparation', count: active.filter(a => a.overallStatus === 'PREPARING').length, avgTime: 0 },
        { stage: 'Verification', count: active.filter(a => a.overallStatus === 'VERIFYING').length, avgTime: 0 },
        { stage: 'Labeling', count: active.filter(a => a.overallStatus === 'LABELING').length, avgTime: 0 },
        { stage: 'Ready', count: active.filter(a => a.overallStatus === 'READY').length, avgTime: 0 }
      ],
      
      todayCompleted,
      todayAccuracy: Math.round(avgAccuracy),
      avgPackingTime: Math.round(avgTime),
      
      urgentTasks: active
        .filter(a => a.priority === 'URGENT' || a.deadline < new Date(Date.now() + 2 * 60 * 60 * 1000))
        .map(a => ({
          taskId: a.taskId,
          orderNumber: (a.order as any)?.orderNumber || 'Unknown',
          priority: a.priority,
          deadline: a.deadline,
          currentStage: a.overallStatus,
          assignedTo: (a.assignedTo as any)?.firstName || 'Unassigned'
        }))
    };
  }
  
  /**
   * Get stock alerts
   */
  static async calculateStockAlerts(thresholds: IAlertThresholds): Promise<IStockAlertData> {
    const Product = mongoose.model('Product');
    
    const lowStock = await Product.find({
      isActive: true,
      stockQuantity: { $lte: thresholds.lowStock, $gt: thresholds.criticalStock }
    }).sort({ stockQuantity: 1 });
    
    const criticalStock = await Product.find({
      isActive: true,
      stockQuantity: { $lte: thresholds.criticalStock, $gt: 0 }
    });
    
    const outOfStock = await Product.find({
      isActive: true,
      stockQuantity: 0
    });
    
    return {
      lowStockCount: lowStock.length,
      criticalStockCount: criticalStock.length,
      outOfStockCount: outOfStock.length,
      
      items: [...criticalStock, ...lowStock].slice(0, 20).map(p => ({
        sku: p.sku,
        name: p.name,
        category: p.category,
        currentStock: p.stockQuantity,
        reorderLevel: p.reorderLevel,
        suggestedOrder: Math.max(p.reorderLevel * 2 - p.stockQuantity, 10),
        lastSold: new Date(), // Would need sales data
        velocity: 'MEDIUM'
      })),
      
      byCategory: [] // Would aggregate by category
    };
  }
  
  /**
   * Get staff activity
   */
  static async calculateStaffActivity(): Promise<IStaffActivityData> {
    const Staff = mongoose.model('Staff');
    const TimeRecord = mongoose.model('TimeRecord');
    
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    
    const allStaff = await Staff.find({ isActive: true });
    
    const todayStats = await Promise.all(
      allStaff.map(async (staff: any) => {
        const activeTask = await TimeRecord.findOne({
          staff: staff._id,
          isInProgress: true
        });
        
        const completedToday = await TimeRecord.countDocuments({
          staff: staff._id,
          completedAt: { $gte: today }
        });
        
        return {
          staffId: staff._id,
          name: `${staff.firstName} ${staff.lastName}`,
          role: staff.role.name,
          tasksCompleted: completedToday,
          hoursActive: staff.metrics.activeHoursToday || 0,
          efficiency: staff.metrics.averagePackingTimeMinutes || 0,
          currentTask: activeTask?.description
        };
      })
    );
    
    return {
      totalStaff: allStaff.length,
      activeNow: todayStats.filter(s => s.currentTask).length,
      onBreak: 0, // Would need break tracking
      idle: todayStats.filter(s => !s.currentTask && s.tasksCompleted === 0).length,
      
      todayStats,
      
      performance: {
        topPerformer: todayStats.sort((a, b) => b.tasksCompleted - a.tasksCompleted)[0]?.name || 'None',
        needsAttention: todayStats.filter(s => s.efficiency === 0).map(s => s.name),
        teamAverage: todayStats.length > 0
          ? todayStats.reduce((sum, s) => sum + s.tasksCompleted, 0) / todayStats.length
          : 0
      }
    };
  }
  
  /**
   * Get client debt/aging
   */
  static async calculateClientDebt(): Promise<IClientDebtData> {
    const Client = mongoose.model('Client');
    const FinancialDocument = mongoose.model('FinancialDocument');
    
    const now = new Date();
    
    // Get all clients with balance
    const clientsWithBalance = await Client.find({
      'account.balanceDue': { $gt: 0 }
    });
    
    const totalReceivables = clientsWithBalance.reduce((sum, c) => sum + c.account.balanceDue, 0);
    
    // Aging buckets
    const agingBuckets = {
      current: 0,
      days1to30: 0,
      days31to60: 0,
      days61to90: 0,
      days90plus: 0
    };
    
    // Get overdue invoices
    const overdueInvoices = await FinancialDocument.find({
      documentType: 'INVOICE',
      status: { $nin: ['PAID', 'CANCELLED', 'DRAFT'] },
      dueDate: { $lt: now }
    }).populate('client.clientId', 'name account');
    
    let totalOverdue = 0;
    
    for (const inv of overdueInvoices) {
      const daysOverdue = Math.ceil((now.getTime() - inv.dueDate!.getTime()) / (1000 * 60 * 60 * 24));
      totalOverdue += inv.balanceDue;
      
      if (daysOverdue <= 30) agingBuckets.current += inv.balanceDue;
      else if (daysOverdue <= 60) agingBuckets.days1to30 += inv.balanceDue;
      else if (daysOverdue <= 90) agingBuckets.days31to60 += inv.balanceDue;
      else agingBuckets.days90plus += inv.balanceDue;
    }
    
    // Top debtors
    const topDebtors = clientsWithBalance
      .sort((a, b) => b.account.balanceDue - a.account.balanceDue)
      .slice(0, 10)
      .map(c => ({
        clientId: c._id,
        clientName: c.name,
        totalDue: c.account.balanceDue,
        overdueAmount: Math.max(0, c.account.balanceDue - c.account.creditLimit),
        oldestInvoice: c.account.oldestUnpaidInvoice,
        daysOverdue: c.account.oldestUnpaidInvoice
          ? Math.ceil((now.getTime() - c.account.oldestUnpaidInvoice.getTime()) / (1000 * 60 * 60 * 24))
          : 0,
        riskLevel: c.flags.isSlowPayer ? 'HIGH' : c.account.balanceDue > 100000 ? 'MEDIUM' : 'LOW'
      }));
    
    return {
      totalReceivables: Math.round(totalReceivables),
      totalOverdue: Math.round(totalOverdue),
      overduePercentage: totalReceivables > 0 ? Math.round((totalOverdue / totalReceivables) * 100) : 0,
      
      aging: [
        { bucket: 'Current', amount: Math.round(agingBuckets.current), count: 0, percentage: 0 },
        { bucket: '1-30 Days', amount: Math.round(agingBuckets.days1to30), count: 0, percentage: 0 },
        { bucket: '31-60 Days', amount: Math.round(agingBuckets.days31to60), count: 0, percentage: 0 },
        { bucket: '61-90 Days', amount: Math.round(agingBuckets.days61to60), count: 0, percentage: 0 },
        { bucket: '90+ Days', amount: Math.round(agingBuckets.days90plus), count: 0, percentage: 0 }
      ],
      
      topDebtors,
      
      recentPayments: [] // Would query recent payments
    };
  }
  
  /**
   * Get time metrics
   */
  static async calculateTimeMetrics(): Promise<ITimeMetricsData> {
    const TimeRecord = mongoose.model('TimeRecord');
    const PackagingTask = mongoose.model('PackagingTask');
    
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    
    // Today's metrics
    const todayRecords = await TimeRecord.find({
      startedAt: { $gte: today },
      isInProgress: false
    });
    
    const completedOnTime = todayRecords.filter(r => 
      r.efficiency.actualDuration <= r.efficiency.expectedDuration
    ).length;
    
    // Bottlenecks from packaging
    const bottlenecks = await PackagingTask.aggregate([
      {
        $match: {
          completedAt: { $gte: today },
          'quality.packingTimeMinutes': { $gt: 0 }
        }
      },
      {
        $group: {
          _id: null,
          avgTime: { $avg: '$quality.packingTimeMinutes' }
        }
      }
    ]);
    
    return {
      avgOrderProcessing: 15, // Would calculate from actual data
      avgPackingTime: Math.round(bottlenecks[0]?.avgTime || 0),
      avgDeliveryTime: 0,
      
      today: {
        totalTasks: todayRecords.length,
        completedOnTime,
        delayed: todayRecords.length - completedOnTime,
        exceptions: 0
      },
      
      trends: [],
      
      bottlenecks: [
        { stage: 'Packing', avgDelay: 15, frequency: 5 }
      ]
    };
  }
  
  // Helper methods
  
  private static async getRevenueForDate(date: Date): Promise<number> {
    const start = new Date(date);
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    
    const FinancialDocument = mongoose.model('FinancialDocument');
    
    const result = await FinancialDocument.aggregate([
      {
        $match: {
          issueDate: { $gte: start, $lt: end },
          documentType: { $in: ['INVOICE', 'CASH_SALE'] },
          status: { $nin: ['CANCELLED'] }
        }
      },
      { $group: { _id: null, total: { $sum: '$total' } } }
    ]);
    
    return result[0]?.total || 0;
  }
  
  private static async getHourlyTrend(start: Date, end: Date): Promise<Array<{ hour: number; revenue: number; profit: number }>> {
    const FinancialDocument = mongoose.model('FinancialDocument');
    
    const hourly = await FinancialDocument.aggregate([
      {
        $match: {
          issueDate: { $gte: start, $lt: end },
          status: { $nin: ['CANCELLED'] }
        }
      },
      {
        $group: {
          _id: { $hour: '$issueDate' },
          revenue: { $sum: '$total' }
        }
      },
      { $sort: { _id: 1 } }
    ]);
    
    return hourly.map(h => ({
      hour: h._id,
      revenue: Math.round(h.revenue),
      profit: Math.round(h.revenue * 0.4) // Estimated
    }));
  }
  
  private static getDateRanges(range: string): any {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    
    return {
      today: {
        start: today,
        end: new Date(today.getTime() + 24 * 60 * 60 * 1000)
      },
      thisWeek: {
        start: new Date(today.getTime() - today.getDay() * 24 * 60 * 60 * 1000),
        end: new Date(today.getTime() + (7 - today.getDay()) * 24 * 60 * 60 * 1000)
      }
    };
  }
}

// ----------------------------------------------------------------------------
// MODEL METHODS
// ----------------------------------------------------------------------------

/**
 * Get widget data
 */
DashboardConfigSchema.methods.getWidgetData = async function(
  widgetType: WidgetType,
  filters?: any
): Promise<any> {
  // Check cache first
  const DashboardCache = mongoose.model<IDashboardCache>('DashboardCache');
  const cacheKey = `${widgetType}_${JSON.stringify(filters)}`;
  
  const cached = await DashboardCache.findOne({
    widgetType,
    cacheKey,
    expiresAt: { $gt: new Date() }
  });
  
  if (cached) {
    return cached.data;
  }
  
  // Calculate fresh
  let data: any;
  
  switch (widgetType) {
    case 'PROFIT_TODAY':
      data = await DashboardEngine.calculateProfitToday();
      break;
    case 'SALES_TODAY':
    case 'SALES_CHART':
      data = await DashboardEngine.calculateSalesData(filters?.dateRange || 'TODAY');
      break;
    case 'PENDING_ORDERS':
      data = await DashboardEngine.calculatePendingOrders();
      break;
    case 'PACKING_STATUS':
      data = await DashboardEngine.calculatePackingStatus();
      break;
    case 'STOCK_ALERTS':
      data = await DashboardEngine.calculateStockAlerts(this.alerts);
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
      data = { message: 'Widget not implemented' };
  }
  
  // Cache result
  const cacheDuration = this.widgets.find(w => w.type === widgetType)?.refreshInterval || 60;
  
  await DashboardCache.create({
    widgetType,
    cacheKey,
    data,
    calculatedAt: new Date(),
    expiresAt: new Date(Date.now() + cacheDuration * 1000)
  });
  
  return data;
};

/**
 * Check alerts and create notifications
 */
DashboardConfigSchema.methods.checkAlerts = async function(): Promise<IDashboardAlert[]> {
  const alerts: IDashboardAlert[] = [];
  
  // Stock alerts
  const stockData = await DashboardEngine.calculateStockAlerts(this.alerts);
  
  if (stockData.criticalStockCount > 0) {
    alerts.push({
      type: 'STOCK',
      severity: 'CRITICAL',
      title: 'Critical Stock Levels',
      message: `${stockData.criticalStockCount} items at critical stock level`,
      sourceWidget: 'STOCK_ALERTS'
    } as IDashboardAlert);
  }
  
  if (stockData.outOfStockCount > 0) {
    alerts.push({
      type: 'STOCK',
      severity: 'CRITICAL',
      title: 'Out of Stock Items',
      message: `${stockData.outOfStockCount} items completely out of stock`,
      sourceWidget: 'STOCK_ALERTS'
    } as IDashboardAlert);
  }
  
  // Financial alerts
  const debtData = await DashboardEngine.calculateClientDebt();
  
  if (debtData.totalOverdue > this.alerts.largeBalance) {
    alerts.push({
      type: 'FINANCIAL',
      severity: 'WARNING',
      title: 'High Overdue Receivables',
      message: `KSh ${debtData.totalOverdue.toLocaleString()} in overdue payments`,
      sourceWidget: 'CLIENT_DEBT'
    } as IDashboardAlert);
  }
  
  // Operational alerts
  const packingData = await DashboardEngine.calculatePackingStatus();
  
  if (packingData.exceptionTasks > this.alerts.exceptionCount) {
    alerts.push({
      type: 'OPERATIONAL',
      severity: 'WARNING',
      title: 'Multiple Packing Exceptions',
      message: `${packingData.exceptionTasks} packaging tasks need attention`,
      sourceWidget: 'PACKING_STATUS'
    } as IDashboardAlert);
  }
  
  if (packingData.urgentTasks.length > 0) {
    alerts.push({
      type: 'OPERATIONAL',
      severity: 'CRITICAL',
      title: 'Urgent Orders Pending',
      message: `${packingData.urgentTasks.length} orders approaching deadline`,
      sourceWidget: 'PACKING_STATUS'
    } as IDashboardAlert);
  }
  
  // Save alerts
  const DashboardAlert = mongoose.model<IDashboardAlert>('DashboardAlert');
  
  for (const alert of alerts) {
    await DashboardAlert.create({
      ...alert,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000)
    });
  }
  
  return alerts;
};

// ----------------------------------------------------------------------------
// STATICS
// ----------------------------------------------------------------------------

/**
 * Get default dashboard for staff
 */
DashboardConfigSchema.statics.getForStaff = async function(
  staffId: Types.ObjectId
): Promise<IDashboardConfig> {
  // Check if staff has shared access
  const shared = await this.findOne({
    'sharedWith.staffId': staffId
  });
  
  if (shared) return shared;
  
  // Return owner's default
  return this.findOne({ isDefault: true }) || this.getDefaultConfig(staffId);
};

/**
 * Create default configuration
 */
DashboardConfigSchema.statics.getDefaultConfig = function(ownerId: Types.ObjectId): IDashboardConfig {
  return new this({
    owner: ownerId,
    name: 'Main Dashboard',
    isDefault: true,
    widgets: [
      { type: 'PROFIT_TODAY', position: { x: 0, y: 0, w: 3, h: 2 }, refreshInterval: 60 },
      { type: 'SALES_TODAY', position: { x: 3, y: 0, w: 3, h: 2 }, refreshInterval: 60 },
      { type: 'PENDING_ORDERS', position: { x: 6, y: 0, w: 3, h: 2 }, refreshInterval: 30 },
      { type: 'PACKING_STATUS', position: { x: 9, y: 0, w: 3, h: 2 }, refreshInterval: 30 },
      { type: 'STOCK_ALERTS', position: { x: 0, y: 2, w: 4, h: 3 }, refreshInterval: 300 },
      { type: 'STAFF_ACTIVITY', position: { x: 4, y: 2, w: 4, h: 3 }, refreshInterval: 60 },
      { type: 'CLIENT_DEBT', position: { x: 8, y: 2, w: 4, h: 3 }, refreshInterval: 300 }
    ],
    alerts: {
      lowStock: 10,
      criticalStock: 5,
      overdueInvoice: 30,
      highValueOrder: 100000,
      negativeCash: true,
      creditLimitWarning: 80,
      packingDelay: 30,
      deliveryOverdue: 4,
      exceptionCount: 3,
      staffIdle: 30,
      errorRate: 5,
      clientComplaint: true,
      largeBalance: 500000
    }
  } as any);
};

// ----------------------------------------------------------------------------
// MODEL EXPORTS
// ----------------------------------------------------------------------------

export const DashboardConfig = mongoose.model<IDashboardConfig>('DashboardConfig', DashboardConfigSchema);
export const DashboardCache = mongoose.model<IDashboardCache>('DashboardCache', DashboardCacheSchema);
export const DashboardAlert = mongoose.model<IDashboardAlert>('DashboardAlert', DashboardAlertSchema);

export { DashboardEngine };

export default { DashboardConfig, DashboardCache, DashboardAlert, DashboardEngine };

// ============================================================================
// INTEGRATION EXAMPLES
// ============================================================================

/**
 * INITIAL DASHBOARD SETUP:
 * 
 * // Create owner's dashboard
 * const dashboard = await DashboardConfig.create({
 *   owner: herStaffId,
 *   name: 'Executive Dashboard',
 *   isDefault: true,
 *   widgets: [
 *     { type: 'PROFIT_TODAY', position: { x: 0, y: 0, w: 4, h: 2 }, refreshInterval: 60 },
 *     { type: 'SALES_CHART', position: { x: 4, y: 0, w: 4, h: 2 }, refreshInterval: 300 },
 *     { type: 'PENDING_APPROVALS', position: { x: 8, y: 0, w: 4, h: 2 }, refreshInterval: 30 },
 *     { type: 'STOCK_ALERTS', position: { x: 0, y: 2, w: 3, h: 3 }, refreshInterval: 600 },
 *     { type: 'PACKING_STATUS', position: { x: 3, y: 2, w: 3, h: 3 }, refreshInterval: 30 },
 *     { type: 'CLIENT_DEBT', position: { x: 6, y: 2, w: 3, h: 3 }, refreshInterval: 300 },
 *     { type: 'STAFF_PERFORMANCE', position: { x: 9, y: 2, w: 3, h: 3 }, refreshInterval: 300 }
 *   ],
 *   alerts: {
 *     lowStock: 10,
 *     overdueInvoice: 30,
 *     highValueOrder: 100000
 *   },
 *   sharedWith: [
 *     { staffId: jackyId, widgets: ['SALES_TODAY', 'PENDING_ORDERS', 'CLIENT_DEBT'], canConfigure: false },
 *     { staffId: gilbertId, widgets: ['STOCK_ALERTS', 'PACKING_STATUS', 'STAFF_PERFORMANCE'], canConfigure: false }
 *   ]
 * });
 */

/**
 * REAL-TIME WIDGET DATA:
 * 
 * // Frontend requests widget data
 * app.get('/api/dashboard/widget/:type', async (req, res) => {
 *   const dashboard = await DashboardConfig.getForStaff(req.user._id);
 *   const data = await dashboard.getWidgetData(req.params.type as WidgetType, req.query);
 *   res.json(data);
 * });
 * 
 * // Profit today response:
 * {
 *   totalRevenue: 125000,
 *   totalCost: 75000,
 *   grossProfit: 50000,
 *   grossMargin: 40,
 *   targetProfit: 60000,
 *   vsYesterday: -12.5,
 *   breakdown: {
 *     cashSales: 45000,
 *     invoicePayments: 80000,
 *     costOfGoods: 70000,
 *     operatingExpenses: 5000
 *   },
 *   hourlyTrend: [
 *     { hour: 8, revenue: 15000, profit: 6000 },
 *     { hour: 9, revenue: 25000, profit: 10000 },
 *     // ...
 *   ]
 * }
 */

/**
 * ALERT MONITORING:
 * 
 * // Run every 5 minutes
 * cron.schedule('* * * * *', async () => {
 *   const dashboards = await DashboardConfig.find();
 *   
 *   for (const dashboard of dashboards) {
 *     const alerts = await dashboard.checkAlerts();
 *     
 *     for (const alert of alerts) {
 *       // Send real-time notification
 *       io.to(`user_${dashboard.owner}`).emit('alert', alert);
 *       
 *       // Send WhatsApp for critical
 *       if (alert.severity === 'CRITICAL') {
 *         await sendWhatsAppAlert(dashboard.owner, alert);
 *       }
 *     }
 *   }
 * });
 */

/**
 * ROLE-BASED VIEWS:
 * 
 * // Jacky (Sales) sees:
 * ['SALES_TODAY', 'PENDING_ORDERS', 'CLIENT_DEBT', 'TOP_CLIENTS', 'MESSAGES_UNREAD']
 * 
 * // Gilbert (Operations) sees:
 * ['STOCK_ALERTS', 'PACKING_STATUS', 'STAFF_ACTIVITY', 'EXCEPTIONS_ALERT', 'TIME_METRICS']
 * 
 * // George (Finance) sees:
 * ['PROFIT_TODAY', 'CASH_POSITION', 'BANK_RECONCILIATION', 'AGING_RECEIVABLES', 'DAILY_TARGET']
 * 
 * // Her (Owner) sees everything
 */

/**
 * DRILL-DOWN CAPABILITY:
 * 
 * // Click on "5 pending orders" in widget
 * app.get('/api/dashboard/drilldown/pending-orders', async (req, res) => {
 *   const orders = await Order.find({
 *     status: { $in: ['CONFIRMED', 'PACKING'] }
 *   }).populate('client', 'name').sort({ promisedDeliveryDate: 1 });
 *   
 *   res.json(orders);
 * });
 * 
 * // Click on "KSh 500,000 overdue" in debt widget
 * app.get('/api/dashboard/drilldown/overdue-invoices', async (req, res) => {
 *   const invoices = await FinancialDocument.find({
 *     documentType: 'INVOICE',
 *     status: { $nin: ['PAID', 'CANCELLED'] },
 *     dueDate: { $lt: new Date() }
 *   }).populate('client.clientId', 'name phone');
 *   
 *   res.json(invoices);
 * });
 */

/**
 * CUSTOM ALERT THRESHOLDS:
 * 
 * // She adjusts her alert levels
 * dashboard.alerts.lowStock = 5;           // Stricter stock control
 * dashboard.alerts.overdueInvoice = 15;    // Faster follow-up
 * dashboard.alerts.highValueOrder = 50000; // More approvals
 * await dashboard.save();
 * 
 * // Immediate effect on next check
 */

/**
 * MOBILE DASHBOARD:
 * 
 * // Simplified view for mobile
 * const mobileWidgets = ['PROFIT_TODAY', 'PENDING_ORDERS', 'STOCK_ALERTS', 'NOTIFICATIONS'];
 * 
 * app.get('/api/dashboard/mobile', async (req, res) => {
 *   const dashboard = await DashboardConfig.getForStaff(req.user._id);
 *   const data = await Promise.all(
 *     mobileWidgets.map(type => dashboard.getWidgetData(type))
 *   );
 *   res.json(data);
 * });
 */
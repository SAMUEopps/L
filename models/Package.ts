// ============================================================================
// PACKAGING FLOW MODULE
// ============================================================================
// Core Purpose: Physical verification checkpoint - catches expensive mistakes
// Philosophy: No scan, no ship. Wrong scan = immediate lock.
// Interconnections:
//   - Triggered by Orders (CONFIRMED status)
//   - Updates Documents (READY FOR DELIVERY → DELIVERED)
//   - Feeds Dashboard (real-time packing status, bottlenecks)
//   - Triggers Messaging (client notifications at each stage)
//   - Logs to Time Management (staff efficiency tracking)
//   - Uses DeliveryPoint (prevents wrong destination)
// ============================================================================

import mongoose, { Schema, Document, Types } from 'mongoose';

// ----------------------------------------------------------------------------
// TYPE DEFINITIONS
// ----------------------------------------------------------------------------

/**
 * Packaging task priority levels
 */
export type PackagingPriority = 'NORMAL' | 'HIGH' | 'URGENT';

/**
 * Overall packaging status workflow
 */
export type PackagingStatus = 
  | 'QUEUED'       // Waiting to start
  | 'PREPARING'    // Gathering items
  | 'VERIFYING'    // Critical checkpoint - scanning items
  | 'LABELING'     // Creating labels
  | 'READY'        // Packed, labeled, waiting for pickup
  | 'HANDED_OFF'   // With delivery driver
  | 'IN_TRANSIT'   // GPS tracking active
  | 'DELIVERED'    // Confirmed receipt
  | 'EXCEPTION';   // Problem occurred

/**
 * Individual stage status
 */
export type StageStatus = 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'FAILED' | 'SKIPPED';

/**
 * Handoff methods
 */
export type HandoffMethod = 'INTERNAL_DRIVER' | 'COURIER' | 'CLIENT_PICKUP' | 'THIRD_PARTY';

/**
 * Exception types
 */
export type ExceptionType = 
  | 'STOCK_SHORTAGE' 
  | 'ITEM_DAMAGED' 
  | 'WRONG_ITEM_DETECTED' 
  | 'CLIENT_CHANGE_REQUEST'
  | 'PACKING_DELAY'
  | 'EQUIPMENT_FAILURE'
  | 'STAFF_UNAVAILABLE'
  | 'DESTINATION_ISSUE';

/**
 * Exception severity
 */
export type ExceptionSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

/**
 * Resolution actions
 */
export type ResolutionAction = 
  | 'CORRECTED' 
  | 'CLIENT_NOTIFIED' 
  | 'SUPERVISOR_APPROVED' 
  | 'ORDER_SPLIT'
  | 'ORDER_CANCELLED'
  | 'SOURCE_ALTERNATIVE';

/**
 * Item gathered during preparation stage
 */
export interface IGatheredItem {
  product: Types.ObjectId;
  sku: string;
  name: string;
  quantityRequired: number;
  quantityGathered: number;
  location: string;           // Shelf/bin code: "A-12-B"
  gatheredBy: Types.ObjectId;
  gatheredAt: Date;
  photo?: string;             // Item at location
}

/**
 * Critical verification checkpoint
 */
export interface IVerifiedItem {
  product: Types.ObjectId;
  sku: string;                // Scanned barcode
  name: string;               // System display name
  photo: string;              // Camera capture (mandatory)
  quantityVerified: number;
  scanTimestamp: Date;
  scanDevice: string;         // "SCANNER-01", "TABLET-A"
  scannedBy: Types.ObjectId;
  
  mismatch?: {
    detected: boolean;
    expectedSku?: string;
    scannedSku?: string;
    expectedName?: string;
    scannedName?: string;
    resolvedBy?: Types.ObjectId;
    resolution?: ResolutionAction;
    resolutionNotes?: string;
    resolvedAt?: Date;
  };
}

/**
 * Packaging materials used
 */
export interface IPackagingMaterials {
  boxType: string;            // "SMALL-CARTON", "LARGE-BOX", "CRATE"
  weight: number;             // kg
  dimensions: {
    length: number;
    width: number;
    height: number;
  };
  fragile: boolean;
  specialHandling?: string;   // "KEEP_DRY", "THIS_SIDE_UP", etc.
  cushioning?: string;        // "Bubble wrap", "Foam"
  cost?: number;              // Material cost tracking
}

/**
 * Destination label - prevents wrong delivery
 */
export interface IDestinationLabel {
  printed: boolean;
  printedAt?: Date;
  barcode: string;            // Tracking ID: TRK-001-2024
  qrCodeData?: string;        // Link to order details
  
  destination: {
    name: string;             // "Client Shop B - Kilimani"
    address: string;
    contactPhone: string;
    contactName?: string;
    deliveryInstructions?: string;
  };
  
  scannedConfirmation: boolean;
  scannedAt?: Date;
  scannedBy?: Types.ObjectId;
  
  labelPhoto?: string;        // Photo of affixed label
}

/**
 * Content label (internal reference)
 */
export interface IContentLabel {
  orderNumber: string;
  documentNumber?: string;    // Invoice number
  itemCount: number;
  totalValue: number;
  fragileWarnings: number;
  specialInstructions?: string[];
}

/**
 * Return label (if needed)
 */
export interface IReturnLabel {
  printed: boolean;
  returnAddress: string;
  returnInstructions?: string;
}

/**
 * Handoff confirmation
 */
export interface IHandoffConfirmation {
  photo: string;              // Package with label visible
  signature?: string;         // Digital signature data
  signatureName?: string;     // Signee name
  pinCode?: string;           // Delivery PIN
  recipientName?: string;
  recipientPhone?: string;
  timestamp: Date;
  gpsLocation?: {
    lat: number;
    lng: number;
    accuracy: number;
  };
  notes?: string;
}

/**
 * Exception record
 */
export interface IPackagingException {
  _id: Types.ObjectId;
  exceptionType: ExceptionType;
  detectedAt: Date;
  detectedBy: Types.ObjectId;
  description: string;
  severity: ExceptionSeverity;
  stage: 'PREPARATION' | 'VERIFICATION' | 'LABELING' | 'HANDOFF';
  
  resolution: {
    status: 'OPEN' | 'RESOLVED' | 'ESCALATED';
    resolvedBy?: Types.ObjectId;
    resolvedAt?: Date;
    action?: ResolutionAction;
    actionNotes?: string;
    newTaskCreated?: Types.ObjectId;
    clientNotified?: boolean;
    notificationSentAt?: Date;
  };
  
  photos?: string[];          // Evidence
  supervisorNotes?: string;
}

/**
 * Quality metrics
 */
export interface IQualityMetrics {
  packingTimeMinutes: number;     // Total from QUEUED to HANDED_OFF
  preparationTimeMinutes?: number;
  verificationTimeMinutes?: number;
  labelingTimeMinutes?: number;
  
  accuracyScore: number;          // 100 = zero mismatches
  mismatchesCount: number;
  
  damageReported: boolean;
  damageDetails?: string;
  
  clientFeedback?: string;
  clientRating?: number;          // 1-5 stars
  
  redeliveryRequired?: boolean;
  redeliveryReason?: string;
}

/**
 * Individual stage tracking
 */
export interface IStageTracking {
  status: StageStatus;
  startedAt?: Date;
  completedAt?: Date;
  durationMinutes?: number;
  notes?: string;
}

/**
 * Preparation stage details
 */
export interface IPreparationStage extends IStageTracking {
  location?: string;              // Packing station
  itemsGathered: IGatheredItem[];
  pickListPrinted?: boolean;
  pickListPrintedAt?: Date;
}

/**
 * Verification stage details
 */
export interface IVerificationStage extends IStageTracking {
  verifiedBy?: Types.ObjectId;    // Different person = double-check
  itemChecks: IVerifiedItem[];
  allItemsVerified: boolean;
  verificationMethod: 'BARCODE_SCAN' | 'MANUAL_CHECK' | 'SUPERVISOR_OVERRIDE';
  overrideReason?: string;
  packagingMaterials: IPackagingMaterials;
  packagePhoto?: string;          // Closed box before labeling
}

/**
 * Labeling stage details
 */
export interface ILabelingStage extends IStageTracking {
  labels: {
    destination: IDestinationLabel;
    content: IContentLabel;
    return?: IReturnLabel;
  };
  labelVerificationPhoto?: string;
}

/**
 * Handoff stage details
 */
export interface IHandoffStage extends IStageTracking {
  handedTo?: Types.ObjectId;      // Delivery person
  handoffMethod: HandoffMethod;
  courierName?: string;           // If external courier
  courierTrackingNumber?: string;
  vehicleInfo?: string;           // "KBC 123X - White Van"
  confirmation: Partial<IHandoffConfirmation>;
  clientNotified: boolean;
  notificationSentAt?: Date;
}

/**
 * Packaging task document
 */
export interface IPackagingTask extends Document {
  // Identity
  taskId: string;                 // PKG-2024-001234
  order: Types.ObjectId;
  document: Types.ObjectId;       // Invoice that triggered this
  
  // Assignment
  assignedTo?: Types.ObjectId;    // Primary packer
  supervisedBy?: Types.ObjectId;  // For high-value checks
  
  // Scheduling
  priority: PackagingPriority;
  scheduledFor: Date;
  deadline: Date;
  
  // Stages (the workflow)
  stages: {
    preparation: IPreparationStage;
    verification: IVerificationStage;
    labeling: ILabelingStage;
    handoff: IHandoffStage;
  };
  
  // Exception handling
  exceptions: IPackagingException[];
  currentException?: Types.ObjectId;
  
  // Quality
  quality: IQualityMetrics;
  
  // Status
  overallStatus: PackagingStatus;
  previousStatus?: PackagingStatus;
  statusHistory: {
    status: PackagingStatus;
    changedAt: Date;
    changedBy: Types.ObjectId;
    reason?: string;
  }[];
  
  // Delivery tracking
  deliveryTracking?: {
    trackingNumber: string;
    courier?: string;
    estimatedDelivery?: Date;
    actualDelivery?: Date;
    deliveryAttempts: number;
    currentLocation?: string;
  };
  
  // Audit
  createdAt: Date;
  updatedAt: Date;
  completedAt?: Date;
  createdBy: Types.ObjectId;
}

// ----------------------------------------------------------------------------
// SUPPORTING MODELS
// ----------------------------------------------------------------------------

/**
 * Packing station configuration
 */
export interface IPackingStation extends Document {
  stationId: string;              // PACK-01, PACK-02
  name: string;                   // "Station A - Main Warehouse"
  location: string;               // Descriptive location
  isActive: boolean;
  
  equipment: Array<{
    type: 'BARCODE_SCANNER' | 'SCALE' | 'LABEL_PRINTER' | 'CAMERA' | 'TABLET' | 'COMPUTER';
    deviceId: string;
    serialNumber?: string;
    lastCalibrated?: Date;
    isOperational: boolean;
    lastMaintenance?: Date;
  }>;
  
  assignedStaff: Types.ObjectId[];  // Who can work here
  currentTask?: Types.ObjectId;     // Active packaging task
  queue: Types.ObjectId[];          // Waiting tasks
  capacity: number;                 // Max concurrent packers
  
  // Stats
  tasksCompletedToday: number;
  averageTaskTimeMinutes: number;
}

/**
 * Delivery point (client location)
 */
export interface IDeliveryPoint extends Document {
  client: Types.ObjectId;
  name: string;                   // "Main Shop", "Warehouse - Mombasa Road"
  type: 'OWN_SHOP' | 'CLIENT_OFFICE' | 'WAREHOUSE' | 'RESIDENTIAL' | 'CONSTRUCTION_SITE';
  
  address: {
    street: string;
    building?: string;
    floor?: string;
    unit?: string;
    city: string;
    county?: string;
    postalCode?: string;
    country: string;
    coordinates?: {
      lat: number;
      lng: number;
    };
  };
  
  contact: {
    name: string;
    phone: string;
    alternativePhone?: string;
    email?: string;
  };
  
  access: {
    gateCode?: string;
    securityCall?: boolean;
    callBeforeArrival?: boolean;
    parkingInstructions?: string;
    deliveryHours?: {
      monday: { start: string; end: string };
      tuesday: { start: string; end: string };
      wednesday: { start: string; end: string };
      thursday: { start: string; end: string };
      friday: { start: string; end: string };
      saturday: { start: string; end: string };
      sunday: { start: string; end: string };
    };
    restrictedAccess?: boolean;
    accessNotes?: string;
  };
  
  deliveryHistory: {
    successfulDeliveries: number;
    failedAttempts: number;
    averageDeliveryTimeMinutes: number;
    lastDeliveryDate?: Date;
    commonIssues?: string[];
  };
  
  isDefault: boolean;
  isActive: boolean;
  requiresSpecialHandling: boolean;
  specialInstructions?: string;
  
  createdAt: Date;
  updatedAt: Date;
}

// ----------------------------------------------------------------------------
// SCHEMA DEFINITIONS
// ----------------------------------------------------------------------------

const GatheredItemSchema = new Schema<IGatheredItem>({
  product: {
    type: Schema.Types.ObjectId,
    ref: 'Product',
    required: true
  },
  sku: {
    type: String,
    required: true,
    uppercase: true
  },
  name: {
    type: String,
    required: true
  },
  quantityRequired: {
    type: Number,
    required: true,
    min: 1
  },
  quantityGathered: {
    type: Number,
    required: true,
    min: 0
  },
  location: {
    type: String,
    required: true
  },
  gatheredBy: {
    type: Schema.Types.ObjectId,
    ref: 'Staff',
    required: true
  },
  gatheredAt: {
    type: Date,
    default: Date.now
  },
  photo: String
}, { _id: true });

const MismatchSchema = new Schema({
  detected: {
    type: Boolean,
    default: false
  },
  expectedSku: String,
  scannedSku: String,
  expectedName: String,
  scannedName: String,
  resolvedBy: {
    type: Schema.Types.ObjectId,
    ref: 'Staff'
  },
  resolution: {
    type: String,
    enum: ['CORRECTED', 'CLIENT_NOTIFIED', 'SUPERVISOR_APPROVED', 'ORDER_SPLIT', 'ORDER_CANCELLED', 'SOURCE_ALTERNATIVE']
  },
  resolutionNotes: String,
  resolvedAt: Date
}, { _id: false });

const VerifiedItemSchema = new Schema<IVerifiedItem>({
  product: {
    type: Schema.Types.ObjectId,
    ref: 'Product',
    required: true
  },
  sku: {
    type: String,
    required: true
  },
  name: {
    type: String,
    required: true
  },
  photo: {
    type: String,
    required: true
  },
  quantityVerified: {
    type: Number,
    required: true
  },
  scanTimestamp: {
    type: Date,
    default: Date.now
  },
  scanDevice: {
    type: String,
    required: true
  },
  scannedBy: {
    type: Schema.Types.ObjectId,
    ref: 'Staff',
    required: true
  },
  mismatch: {
    type: MismatchSchema,
    default: () => ({ detected: false })
  }
}, { _id: true });

const PackagingMaterialsSchema = new Schema<IPackagingMaterials>({
  boxType: {
    type: String,
    required: true
  },
  weight: {
    type: Number,
    default: 0
  },
  dimensions: {
    length: Number,
    width: Number,
    height: Number
  },
  fragile: {
    type: Boolean,
    default: false
  },
  specialHandling: String,
  cushioning: String,
  cost: Number
}, { _id: false });

const DestinationLabelSchema = new Schema<IDestinationLabel>({
  printed: {
    type: Boolean,
    default: false
  },
  printedAt: Date,
  barcode: {
    type: String,
    required: true
  },
  qrCodeData: String,
  destination: {
    name: {
      type: String,
      required: true
    },
    address: {
      type: String,
      required: true
    },
    contactPhone: {
      type: String,
      required: true
    },
    contactName: String,
    deliveryInstructions: String
  },
  scannedConfirmation: {
    type: Boolean,
    default: false
  },
  scannedAt: Date,
  scannedBy: {
    type: Schema.Types.ObjectId,
    ref: 'Staff'
  },
  labelPhoto: String
}, { _id: false });

const ContentLabelSchema = new Schema<IContentLabel>({
  orderNumber: {
    type: String,
    required: true
  },
  documentNumber: String,
  itemCount: {
    type: Number,
    required: true
  },
  totalValue: {
    type: Number,
    default: 0
  },
  fragileWarnings: {
    type: Number,
    default: 0
  },
  specialInstructions: [String]
}, { _id: false });

const ReturnLabelSchema = new Schema<IReturnLabel>({
  printed: {
    type: Boolean,
    default: false
  },
  returnAddress: String,
  returnInstructions: String
}, { _id: false });

const HandoffConfirmationSchema = new Schema<IHandoffConfirmation>({
  photo: {
    type: String,
    required: true
  },
  signature: String,
  signatureName: String,
  pinCode: String,
  recipientName: String,
  recipientPhone: String,
  timestamp: {
    type: Date,
    default: Date.now
  },
  gpsLocation: {
    lat: Number,
    lng: Number,
    accuracy: Number
  },
  notes: String
}, { _id: false });

const ExceptionSchema = new Schema<IPackagingException>({
  exceptionType: {
    type: String,
    enum: ['STOCK_SHORTAGE', 'ITEM_DAMAGED', 'WRONG_ITEM_DETECTED', 'CLIENT_CHANGE_REQUEST', 
           'PACKING_DELAY', 'EQUIPMENT_FAILURE', 'STAFF_UNAVAILABLE', 'DESTINATION_ISSUE'],
    required: true
  },
  detectedAt: {
    type: Date,
    default: Date.now
  },
  detectedBy: {
    type: Schema.Types.ObjectId,
    ref: 'Staff',
    required: true
  },
  description: {
    type: String,
    required: true
  },
  severity: {
    type: String,
    enum: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'],
    required: true
  },
  stage: {
    type: String,
    enum: ['PREPARATION', 'VERIFICATION', 'LABELING', 'HANDOFF'],
    required: true
  },
  resolution: {
    status: {
      type: String,
      enum: ['OPEN', 'RESOLVED', 'ESCALATED'],
      default: 'OPEN'
    },
    resolvedBy: {
      type: Schema.Types.ObjectId,
      ref: 'Staff'
    },
    resolvedAt: Date,
    action: {
      type: String,
      enum: ['CORRECTED', 'CLIENT_NOTIFIED', 'SUPERVISOR_APPROVED', 'ORDER_SPLIT', 
             'ORDER_CANCELLED', 'SOURCE_ALTERNATIVE']
    },
    actionNotes: String,
    newTaskCreated: {
      type: Schema.Types.ObjectId,
      ref: 'PackagingTask'
    },
    clientNotified: {
      type: Boolean,
      default: false
    },
    notificationSentAt: Date
  },
  photos: [String],
  supervisorNotes: String
}, { _id: true });

const QualityMetricsSchema = new Schema<IQualityMetrics>({
  packingTimeMinutes: {
    type: Number,
    default: 0
  },
  preparationTimeMinutes: Number,
  verificationTimeMinutes: Number,
  labelingTimeMinutes: Number,
  accuracyScore: {
    type: Number,
    default: 100
  },
  mismatchesCount: {
    type: Number,
    default: 0
  },
  damageReported: {
    type: Boolean,
    default: false
  },
  damageDetails: String,
  clientFeedback: String,
  clientRating: Number,
  redeliveryRequired: Boolean,
  redeliveryReason: String
}, { _id: false });

const StageTrackingSchema = new Schema({
  status: {
    type: String,
    enum: ['PENDING', 'IN_PROGRESS', 'COMPLETED', 'FAILED', 'SKIPPED'],
    default: 'PENDING'
  },
  startedAt: Date,
  completedAt: Date,
  durationMinutes: Number,
  notes: String
}, { _id: false });

// ----------------------------------------------------------------------------
// MAIN PACKAGING TASK SCHEMA
// ----------------------------------------------------------------------------

const PreparationStageSchema = new Schema<IPreparationStage>({
  ...StageTrackingSchema.obj,
  location: String,
  itemsGathered: [GatheredItemSchema],
  pickListPrinted: Boolean,
  pickListPrintedAt: Date
});

const VerificationStageSchema = new Schema<IVerificationStage>({
  ...StageTrackingSchema.obj,
  verifiedBy: {
    type: Schema.Types.ObjectId,
    ref: 'Staff'
  },
  itemChecks: [VerifiedItemSchema],
  allItemsVerified: {
    type: Boolean,
    default: false
  },
  verificationMethod: {
    type: String,
    enum: ['BARCODE_SCAN', 'MANUAL_CHECK', 'SUPERVISOR_OVERRIDE'],
    default: 'BARCODE_SCAN'
  },
  overrideReason: String,
  packagingMaterials: {
    type: PackagingMaterialsSchema,
    default: () => ({})
  },
  packagePhoto: String
});

const LabelingStageSchema = new Schema<ILabelingStage>({
  ...StageTrackingSchema.obj,
  labels: {
    destination: {
      type: DestinationLabelSchema,
      required: true
    },
    content: {
      type: ContentLabelSchema,
      required: true
    },
    return: ReturnLabelSchema
  },
  labelVerificationPhoto: String
});

const HandoffStageSchema = new Schema<IHandoffStage>({
  ...StageTrackingSchema.obj,
  handedTo: {
    type: Schema.Types.ObjectId,
    ref: 'Staff'
  },
  handoffMethod: {
    type: String,
    enum: ['INTERNAL_DRIVER', 'COURIER', 'CLIENT_PICKUP', 'THIRD_PARTY'],
    required: true
  },
  courierName: String,
  courierTrackingNumber: String,
  vehicleInfo: String,
  confirmation: {
    type: HandoffConfirmationSchema,
    default: () => ({})
  },
  clientNotified: {
    type: Boolean,
    default: false
  },
  notificationSentAt: Date
});

const PackagingTaskSchema = new Schema<IPackagingTask>({
  // Identity
  taskId: {
    type: String,
    unique: true,
    required: true,
    index: true
  },
  
  order: {
    type: Schema.Types.ObjectId,
    ref: 'Order',
    required: true,
    index: true
  },
  
  document: {
    type: Schema.Types.ObjectId,
    ref: 'FinancialDocument',
    required: true
  },

  // Assignment
  assignedTo: {
    type: Schema.Types.ObjectId,
    ref: 'Staff',
    index: true
  },
  
  supervisedBy: {
    type: Schema.Types.ObjectId,
    ref: 'Staff'
  },

  // Scheduling
  priority: {
    type: String,
    enum: ['NORMAL', 'HIGH', 'URGENT'],
    default: 'NORMAL',
    index: true
  },
  
  scheduledFor: {
    type: Date,
    required: true,
    index: true
  },
  
  deadline: {
    type: Date,
    required: true,
    index: true
  },

  // Stages
  stages: {
    preparation: {
      type: PreparationStageSchema,
      default: () => ({ status: 'PENDING', itemsGathered: [] })
    },
    verification: {
      type: VerificationStageSchema,
      default: () => ({ status: 'PENDING', itemChecks: [], allItemsVerified: false })
    },
    labeling: {
      type: LabelingStageSchema,
      default: () => ({ status: 'PENDING' })
    },
    handoff: {
      type: HandoffStageSchema,
      default: () => ({ status: 'PENDING', handoffMethod: 'INTERNAL_DRIVER' })
    }
  },

  // Exceptions
  exceptions: [ExceptionSchema],
  currentException: {
    type: Schema.Types.ObjectId,
    index: true
  },

  // Quality
  quality: {
    type: QualityMetricsSchema,
    default: () => ({})
  },

  // Status
  overallStatus: {
    type: String,
    enum: ['QUEUED', 'PREPARING', 'VERIFYING', 'LABELING', 'READY', 
           'HANDED_OFF', 'IN_TRANSIT', 'DELIVERED', 'EXCEPTION'],
    default: 'QUEUED',
    index: true
  },
  
  previousStatus: String,
  
  statusHistory: [{
    status: {
      type: String,
      enum: ['QUEUED', 'PREPARING', 'VERIFYING', 'LABELING', 'READY', 
             'HANDED_OFF', 'IN_TRANSIT', 'DELIVERED', 'EXCEPTION']
    },
    changedAt: {
      type: Date,
      default: Date.now
    },
    changedBy: {
      type: Schema.Types.ObjectId,
      ref: 'Staff',
      required: true
    },
    reason: String
  }],

  // Delivery tracking
  deliveryTracking: {
    trackingNumber: String,
    courier: String,
    estimatedDelivery: Date,
    actualDelivery: Date,
    deliveryAttempts: {
      type: Number,
      default: 0
    },
    currentLocation: String
  },

  // Audit
  createdBy: {
    type: Schema.Types.ObjectId,
    ref: 'Staff',
    required: true
  }

}, {
  timestamps: true,
  toJSON: { virtuals: true },
  toObject: { virtuals: true }
});

// ----------------------------------------------------------------------------
// PACKING STATION SCHEMA
// ----------------------------------------------------------------------------

const PackingStationSchema = new Schema<IPackingStation>({
  stationId: {
    type: String,
    unique: true,
    required: true
  },
  name: {
    type: String,
    required: true
  },
  location: {
    type: String,
    required: true
  },
  isActive: {
    type: Boolean,
    default: true
  },
  
  equipment: [{
    type: {
      type: String,
      enum: ['BARCODE_SCANNER', 'SCALE', 'LABEL_PRINTER', 'CAMERA', 'TABLET', 'COMPUTER'],
      required: true
    },
    deviceId: {
      type: String,
      required: true
    },
    serialNumber: String,
    lastCalibrated: Date,
    isOperational: {
      type: Boolean,
      default: true
    },
    lastMaintenance: Date
  }],
  
  assignedStaff: [{
    type: Schema.Types.ObjectId,
    ref: 'Staff'
  }],
  
  currentTask: {
    type: Schema.Types.ObjectId,
    ref: 'PackagingTask'
  },
  
  queue: [{
    type: Schema.Types.ObjectId,
    ref: 'PackagingTask'
  }],
  
  capacity: {
    type: Number,
    default: 1
  },
  
  tasksCompletedToday: {
    type: Number,
    default: 0
  },
  
  averageTaskTimeMinutes: {
    type: Number,
    default: 0
  }

}, { timestamps: true });

// ----------------------------------------------------------------------------
// DELIVERY POINT SCHEMA
// ----------------------------------------------------------------------------

const DeliveryPointSchema = new Schema<IDeliveryPoint>({
  client: {
    type: Schema.Types.ObjectId,
    ref: 'Client',
    required: true,
    index: true
  },
  
  name: {
    type: String,
    required: true
  },
  
  type: {
    type: String,
    enum: ['OWN_SHOP', 'CLIENT_OFFICE', 'WAREHOUSE', 'RESIDENTIAL', 'CONSTRUCTION_SITE'],
    required: true
  },
  
  address: {
    street: {
      type: String,
      required: true
    },
    building: String,
    floor: String,
    unit: String,
    city: {
      type: String,
      required: true
    },
    county: String,
    postalCode: String,
    country: {
      type: String,
      default: 'Kenya'
    },
    coordinates: {
      lat: Number,
      lng: Number
    }
  },
  
  contact: {
    name: {
      type: String,
      required: true
    },
    phone: {
      type: String,
      required: true
    },
    alternativePhone: String,
    email: String
  },
  
  access: {
    gateCode: String,
    securityCall: Boolean,
    callBeforeArrival: Boolean,
    parkingInstructions: String,
    deliveryHours: {
      monday: {
        start: { type: String, default: '09:00' },
        end: { type: String, default: '17:00' }
      },
      tuesday: {
        start: { type: String, default: '09:00' },
        end: { type: String, default: '17:00' }
      },
      wednesday: {
        start: { type: String, default: '09:00' },
        end: { type: String, default: '17:00' }
      },
      thursday: {
        start: { type: String, default: '09:00' },
        end: { type: String, default: '17:00' }
      },
      friday: {
        start: { type: String, default: '09:00' },
        end: { type: String, default: '17:00' }
      },
      saturday: {
        start: { type: String, default: '09:00' },
        end: { type: String, default: '13:00' }
      },
      sunday: {
        start: { type: String, default: '00:00' },
        end: { type: String, default: '00:00' }
      }
    },
    restrictedAccess: Boolean,
    accessNotes: String
  },
  
  deliveryHistory: {
    successfulDeliveries: {
      type: Number,
      default: 0
    },
    failedAttempts: {
      type: Number,
      default: 0
    },
    averageDeliveryTimeMinutes: {
      type: Number,
      default: 0
    },
    lastDeliveryDate: Date,
    commonIssues: [String]
  },
  
  isDefault: {
    type: Boolean,
    default: false
  },
  
  isActive: {
    type: Boolean,
    default: true
  },
  
  requiresSpecialHandling: {
    type: Boolean,
    default: false
  },
  
  specialInstructions: String

}, { timestamps: true });

// ----------------------------------------------------------------------------
// INDEXES
// ----------------------------------------------------------------------------

PackagingTaskSchema.index({ order: 1, overallStatus: 1 });
PackagingTaskSchema.index({ assignedTo: 1, overallStatus: 1 });
PackagingTaskSchema.index({ deadline: 1, priority: 1, overallStatus: 1 });
PackagingTaskSchema.index({ 'stages.preparation.location': 1, overallStatus: 1 });
PackagingTaskSchema.index({ createdAt: -1 });

// ----------------------------------------------------------------------------
// VIRTUALS
// ----------------------------------------------------------------------------

/**
 * Is this task overdue?
 */
PackagingTaskSchema.virtual('isOverdue').get(function(this: IPackagingTask) {
  return new Date() > this.deadline && !['DELIVERED', 'EXCEPTION'].includes(this.overallStatus);
});

/**
 * Minutes until deadline
 */
PackagingTaskSchema.virtual('minutesUntilDeadline').get(function(this: IPackagingTask) {
  return Math.ceil((this.deadline.getTime() - Date.now()) / 60000);
});

/**
 * Current stage name
 */
PackagingTaskSchema.virtual('currentStage').get(function(this: IPackagingTask) {
  const stages = ['preparation', 'verification', 'labeling', 'handoff'] as const;
  for (const stage of stages) {
    if (this.stages[stage].status !== 'COMPLETED') {
      return stage;
    }
  }
  return 'completed';
});

/**
 * Progress percentage
 */
PackagingTaskSchema.virtual('progressPercent').get(function(this: IPackagingTask) {
  const stageWeights = { preparation: 25, verification: 40, labeling: 20, handoff: 15 };
  let completed = 0;
  
  for (const [stage, weight] of Object.entries(stageWeights)) {
    if (this.stages[stage as keyof typeof this.stages].status === 'COMPLETED') {
      completed += weight;
    }
  }
  
  return completed;
});

// ----------------------------------------------------------------------------
// METHODS
// ----------------------------------------------------------------------------

/**
 * Start preparation stage
 */
PackagingTaskSchema.methods.startPreparation = async function(
  staffId: Types.ObjectId,
  stationId: string
): Promise<void> {
  if (this.overallStatus !== 'QUEUED') {
    throw new Error('Task must be in QUEUED status to start preparation');
  }
  
  this.assignedTo = staffId;
  this.stages.preparation.status = 'IN_PROGRESS';
  this.stages.preparation.startedAt = new Date();
  this.stages.preparation.location = stationId;
  this.overallStatus = 'PREPARING';
  
  this.statusHistory.push({
    status: 'PREPARING',
    changedBy: staffId,
    reason: 'Started preparation'
  });
  
  // Update packing station
  await mongoose.model<IPackingStation>('PackingStation').findOneAndUpdate(
    { stationId },
    { currentTask: this._id }
  );
  
  // Log to Time Management
  await this.logTimeEntry('PREPARATION', 'START', staffId);
};

/**
 * Record gathered item
 */
PackagingTaskSchema.methods.recordGatheredItem = function(
  itemData: Omit<IGatheredItem, 'gatheredAt'>,
  staffId: Types.ObjectId
): void {
  if (this.stages.preparation.status !== 'IN_PROGRESS') {
    throw new Error('Preparation not in progress');
  }
  
  this.stages.preparation.itemsGathered.push({
    ...itemData,
    gatheredAt: new Date()
  } as IGatheredItem);
};

/**
 * Complete preparation, start verification
 */
PackagingTaskSchema.methods.completePreparation = async function(
  staffId: Types.ObjectId
): Promise<void> {
  // Validate all items gathered
  const gatheredSkus = this.stages.preparation.itemsGathered.map((i: { sku: any; }) => i.sku);
  // Would validate against order items here
  
  this.stages.preparation.status = 'COMPLETED';
  this.stages.preparation.completedAt = new Date();
  this.stages.preparation.durationMinutes = Math.round(
    (this.stages.preparation.completedAt!.getTime() - this.stages.preparation.startedAt!.getTime()) / 60000
  );
  
  // Start verification
  this.stages.verification.status = 'IN_PROGRESS';
  this.stages.verification.startedAt = new Date();
  this.overallStatus = 'VERIFYING';
  
  this.statusHistory.push({
    status: 'VERIFYING',
    changedBy: staffId,
    reason: 'Preparation complete, starting verification'
  });
  
  await this.logTimeEntry('PREPARATION', 'COMPLETE', staffId);
  await this.logTimeEntry('VERIFICATION', 'START', staffId);
};

/**
 * Verify item (critical checkpoint)
 */
PackagingTaskSchema.methods.verifyItem = async function(
  verificationData: Omit<IVerifiedItem, 'scanTimestamp'>,
  staffId: Types.ObjectId
): Promise<{ success: boolean; mismatch?: boolean; message?: string }> {
  if (this.stages.verification.status !== 'IN_PROGRESS') {
    throw new Error('Verification not in progress');
  }
  
  // Check for mismatch
  const orderItem = await this.getOrderItem(verificationData.sku);
  const mismatch = orderItem ? orderItem.sku !== verificationData.sku : true;
  
  const verifiedItem: IVerifiedItem = {
    ...verificationData,
    scanTimestamp: new Date(),
    scannedBy: staffId,
    mismatch: {
      detected: mismatch,
      expectedSku: orderItem?.sku,
      scannedSku: verificationData.sku,
      expectedName: orderItem?.name,
      scannedName: verificationData.name
    }
  };
  
  this.stages.verification.itemChecks.push(verifiedItem);
  
  if (mismatch) {
    // CRITICAL: Lock the process
    this.stages.verification.allItemsVerified = false;
    
    // Create exception
    const exception: IPackagingException = {
      _id: new Types.ObjectId(),
      exceptionType: 'WRONG_ITEM_DETECTED',
      detectedAt: new Date(),
      detectedBy: staffId,
      description: `Scanned ${verificationData.sku} but expected ${orderItem?.sku}`,
      severity: 'HIGH',
      stage: 'VERIFICATION',
      resolution: { status: 'OPEN' }
    };
    
    this.exceptions.push(exception);
    this.currentException = exception._id;
    this.previousStatus = this.overallStatus;
    this.overallStatus = 'EXCEPTION';
    
    // Alert supervisor
    await this.notifySupervisor('WRONG_ITEM', exception);
    
    return { 
      success: false, 
      mismatch: true, 
      message: `MISMATCH DETECTED: Expected ${orderItem?.sku}, got ${verificationData.sku}` 
    };
  }
  
  // Check if all items verified
  const order = await mongoose.model('Order').findById(this.order);
  if (this.stages.verification.itemChecks.length >= order.items.length) {
    this.stages.verification.allItemsVerified = true;
  }
  
  return { success: true };
};

/**
 * Resolve mismatch exception
 */
PackagingTaskSchema.methods.resolveMismatch = async function(
  exceptionId: Types.ObjectId,
  resolution: ResolutionAction,
  resolvedBy: Types.ObjectId,
  notes?: string
): Promise<void> {
  const exception = this.exceptions.find((e: { _id: { toString: () => string; }; }) => e._id.toString() === exceptionId.toString());
  if (!exception) throw new Error('Exception not found');
  
  exception.resolution.status = 'RESOLVED';
  exception.resolution.resolvedBy = resolvedBy;
  exception.resolution.resolvedAt = new Date();
  exception.resolution.action = resolution;
  exception.resolution.actionNotes = notes;
  
  // Update the verified item with resolution
  const itemCheck = this.stages.verification.itemChecks.find(
      (    ic: { mismatch: { detected: any; resolution: any; }; }) => ic.mismatch?.detected && !ic.mismatch?.resolution
  );
  
  if (itemCheck) {
    itemCheck.mismatch!.resolvedBy = resolvedBy;
    itemCheck.mismatch!.resolution = resolution;
    itemCheck.mismatch!.resolvedAt = new Date();
  }
  
  // Resume based on resolution
  if (resolution === 'CORRECTED') {
    this.overallStatus = this.previousStatus || 'VERIFYING';
    this.currentException = undefined;
  } else if (resolution === 'CLIENT_NOTIFIED') {
    // Continue with substitution
    this.overallStatus = 'VERIFYING';
  } else if (resolution === 'SUPERVISOR_APPROVED') {
    this.stages.verification.verificationMethod = 'SUPERVISOR_OVERRIDE';
    this.stages.verification.overrideReason = notes;
    this.overallStatus = 'VERIFYING';
  }
  
  this.statusHistory.push({
    status: this.overallStatus,
    changedBy: resolvedBy,
    reason: `Exception resolved: ${resolution}`
  });
};

/**
 * Complete verification, start labeling
 */
PackagingTaskSchema.methods.completeVerification = async function(
  staffId: Types.ObjectId,
  materials: IPackagingMaterials,
  packagePhoto: string
): Promise<void> {
  if (!this.stages.verification.allItemsVerified) {
    throw new Error('Not all items verified');
  }
  
  this.stages.verification.status = 'COMPLETED';
  this.stages.verification.completedAt = new Date();
  this.stages.verification.durationMinutes = Math.round(
    (this.stages.verification.completedAt.getTime() - this.stages.verification.startedAt!.getTime()) / 60000
  );
  this.stages.verification.packagingMaterials = materials;
  this.stages.verification.packagePhoto = packagePhoto;
  
  // Calculate accuracy
  const mismatches = this.stages.verification.itemChecks.filter((ic: { mismatch: { detected: any; }; }) => ic.mismatch?.detected).length;
  this.quality.mismatchesCount = mismatches;
  this.quality.accuracyScore = Math.round(
    ((this.stages.verification.itemChecks.length - mismatches) / this.stages.verification.itemChecks.length) * 100
  );
  
  // Start labeling
  this.stages.labeling.status = 'IN_PROGRESS';
  this.stages.labeling.startedAt = new Date();
  this.overallStatus = 'LABELING';
  
  // Generate labels
  await this.generateLabels(staffId);
  
  this.statusHistory.push({
    status: 'LABELING',
    changedBy: staffId,
    reason: 'Verification complete'
  });
  
  await this.logTimeEntry('VERIFICATION', 'COMPLETE', staffId);
};

/**
 * Generate destination and content labels
 */
PackagingTaskSchema.methods.generateLabels = async function(staffId: Types.ObjectId): Promise<void> {
  const order = await mongoose.model('Order').findById(this.order);
  const document = await mongoose.model('FinancialDocument').findById(this.document);
  const deliveryPoint = await mongoose.model<IDeliveryPoint>('DeliveryPoint').findOne({
    client: order.client
  });
  
  // Generate tracking barcode
  const trackingNumber = await this.generateTrackingNumber();
  
  this.stages.labeling.labels.destination = {
    printed: false,
    barcode: trackingNumber,
    destination: {
      name: deliveryPoint?.name || 'Default Location',
      address: deliveryPoint?.address.street || '',
      contactPhone: deliveryPoint?.contact.phone || '',
      contactName: deliveryPoint?.contact.name,
      deliveryInstructions: deliveryPoint?.specialInstructions
    },
    scannedConfirmation: false
  };
  
  this.stages.labeling.labels.content = {
    orderNumber: order.orderNumber,
    documentNumber: document?.documentNumber,
    itemCount: order.items.length,
    totalValue: document?.total || 0,
    fragileWarnings: this.stages.verification.packagingMaterials.fragile ? 1 : 0
  };
};

/**
 * Confirm label affixed (prevents wrong destination)
 */
PackagingTaskSchema.methods.confirmLabelAffixed = async function(
  staffId: Types.ObjectId,
  labelPhoto: string
): Promise<{ success: boolean; message?: string }> {
  // CRITICAL: Must scan label before affixing
  if (!this.stages.labeling.labels.destination.scannedConfirmation) {
    return { 
      success: false, 
      message: 'SECURITY CHECK: You must scan the label BEFORE affixing to package' 
    };
  }
  
  this.stages.labeling.labelVerificationPhoto = labelPhoto;
  this.stages.labeling.status = 'COMPLETED';
  this.stages.labeling.completedAt = new Date();
  this.stages.labeling.durationMinutes = Math.round(
    (this.stages.labeling.completedAt.getTime() - this.stages.labeling.startedAt!.getTime()) / 60000
  );
  
  this.overallStatus = 'READY';
  this.statusHistory.push({
    status: 'READY',
    changedBy: staffId,
    reason: 'Labeling complete, package ready'
  });
  
  // Notify client
  await this.notifyClient('PACKAGE_READY');
  
  return { success: true };
};

/**
 * Scan label confirmation (security checkpoint)
 */
PackagingTaskSchema.methods.scanLabelConfirmation = function(
  staffId: Types.ObjectId,
  scannedBarcode: string
): { success: boolean; message: string } {
  const expectedBarcode = this.stages.labeling.labels.destination.barcode;
  
  if (scannedBarcode !== expectedBarcode) {
    // WRONG LABEL ALERT
    return {
      success: false,
      message: `WRONG LABEL DETECTED! Expected ${expectedBarcode}, scanned ${scannedBarcode}. DO NOT AFFIX!`
    };
  }
  
  this.stages.labeling.labels.destination.scannedConfirmation = true;
  this.stages.labeling.labels.destination.scannedAt = new Date();
  this.stages.labeling.labels.destination.scannedBy = staffId;
  
  return { success: true, message: 'Label verified. You may now affix to package.' };
};

/**
 * Handoff to delivery
 */
PackagingTaskSchema.methods.handoff = async function(
  handoffData: {
    method: HandoffMethod;
    handedTo?: Types.ObjectId;
    courierName?: string;
    courierTrackingNumber?: string;
    vehicleInfo?: string;
    confirmationPhoto: string;
    recipientName?: string;
    gpsLocation?: { lat: number; lng: number };
  },
  staffId: Types.ObjectId
): Promise<void> {
  if (this.overallStatus !== 'READY') {
    throw new Error('Package must be READY before handoff');
  }
  
  this.stages.handoff.status = 'COMPLETED';
  this.stages.handoff.completedAt = new Date();
  this.stages.handoff.durationMinutes = Math.round(
    (this.stages.handoff.completedAt.getTime() - this.stages.handoff.startedAt!.getTime()) / 60000
  );
  this.stages.handoff.handoffMethod = handoffData.method;
  this.stages.handoff.handedTo = handoffData.handedTo;
  this.stages.handoff.courierName = handoffData.courierName;
  this.stages.handoff.courierTrackingNumber = handoffData.courierTrackingNumber;
  this.stages.handoff.vehicleInfo = handoffData.vehicleInfo;
  this.stages.handoff.confirmation = {
    photo: handoffData.confirmationPhoto,
    recipientName: handoffData.recipientName,
    timestamp: new Date(),
    gpsLocation: handoffData.gpsLocation
  };
  
  this.overallStatus = 'HANDED_OFF';
  this.deliveryTracking = {
    trackingNumber: this.stages.labeling.labels.destination.barcode,
    courier: handoffData.courierName,
    estimatedDelivery: new Date(Date.now() + 24 * 60 * 60 * 1000), // Tomorrow
    deliveryAttempts: 0
  };
  
  this.statusHistory.push({
    status: 'HANDED_OFF',
    changedBy: staffId,
    reason: `Handed to ${handoffData.method}`
  });
  
  // Notify client
  await this.notifyClient('DISPATCHED');
  
  // Update document status
  await mongoose.model('FinancialDocument').findByIdAndUpdate(this.document, {
    status: 'DELIVERED' // Or intermediate status
  });
  
  // Complete time tracking
  await this.completeTimeTracking(staffId);
};

/**
 * Confirm delivery
 */
PackagingTaskSchema.methods.confirmDelivery = async function(
  confirmationData: {
    deliveredAt: Date;
    recipientName: string;
    signature?: string;
    photo?: string;
    gpsLocation?: { lat: number; lng: number };
    notes?: string;
  },
  staffId: Types.ObjectId
): Promise<void> {
  this.overallStatus = 'DELIVERED';
  this.completedAt = new Date();
  this.deliveryTracking!.actualDelivery = confirmationData.deliveredAt;
  
  this.quality.packingTimeMinutes = Math.round(
    (this.completedAt.getTime() - this.createdAt.getTime()) / 60000
  );
  
  this.statusHistory.push({
    status: 'DELIVERED',
    changedBy: staffId,
    reason: 'Delivery confirmed'
  });
  
  // Update order
  await mongoose.model('Order').findByIdAndUpdate(this.order, {
    status: 'DELIVERED',
    actualDeliveryDate: confirmationData.deliveredAt
  });
  
  // Request feedback
  await this.requestClientFeedback();
};

/**
 * Create exception
 */
PackagingTaskSchema.methods.createException = async function(
  type: ExceptionType,
  description: string,
  severity: ExceptionSeverity,
  staffId: Types.ObjectId,
  photos?: string[]
): Promise<Types.ObjectId> {
  const exception: IPackagingException = {
    _id: new Types.ObjectId(),
    exceptionType: type,
    detectedAt: new Date(),
    detectedBy: staffId,
    description,
    severity,
    stage: this.currentStage.toUpperCase() as any,
    resolution: { status: 'OPEN' },
    photos
  };
  
  this.exceptions.push(exception);
  this.currentException = exception._id;
  this.previousStatus = this.overallStatus;
  this.overallStatus = 'EXCEPTION';
  
  this.statusHistory.push({
    status: 'EXCEPTION',
    changedBy: staffId,
    reason: `${type}: ${description}`
  });
  
  // Notify relevant parties
  if (severity === 'HIGH' || severity === 'CRITICAL') {
    await this.notifySupervisor(type, exception);
  }
  
  if (type === 'STOCK_SHORTAGE' || type === 'CLIENT_CHANGE_REQUEST') {
    await this.notifyClient('DELAY', exception);
  }
  
  return exception._id;
};

// ----------------------------------------------------------------------------
// HELPER METHODS
// ----------------------------------------------------------------------------

/**
 * Get order item by SKU
 */
PackagingTaskSchema.methods.getOrderItem = async function(sku: string): Promise<any> {
  const order = await mongoose.model('Order').findById(this.order);
  return order.items.find((i: any) => i.sku === sku);
};

/**
 * Generate tracking number
 */
PackagingTaskSchema.methods.generateTrackingNumber = async function(): Promise<string> {
  const count = await mongoose.model('PackagingTask').countDocuments();
  return `TRK-${new Date().getFullYear()}-${String(count + 1).padStart(6, '0')}`;
};

/**
 * Log time entry to Time Management
 */
PackagingTaskSchema.methods.logTimeEntry = async function(
  stage: string,
  action: 'START' | 'COMPLETE',
  staffId: Types.ObjectId
): Promise<void> {
  const TimeRecord = mongoose.model('TimeRecord');
  await TimeRecord.startTask(
    staffId,
    'PACKING',
    {
      module: 'PACKAGING',
      entityId: this._id,
      entityNumber: this.taskId
    },
    `${stage} ${action}: ${this.taskId}`,
    { deviceId: 'PACKING-STATION', type: 'TABLET' }
  );
};

/**
 * Complete time tracking
 */
PackagingTaskSchema.methods.completeTimeTracking = async function(staffId: Types.ObjectId): Promise<void> {
  const TimeRecord = mongoose.model('TimeRecord');
  await TimeRecord.completeTask(staffId, this._id, 'COMPLETED');
};

/**
 * Notify supervisor of issue
 */
PackagingTaskSchema.methods.notifySupervisor = async function(
  type: string,
  exception: IPackagingException
): Promise<void> {
  const Message = mongoose.model('Message');
  await Message.createSystemNotification(
    `Packaging Exception: ${type}`,
    `Task ${this.taskId}: ${exception.description}`,
    {
      relatedTo: 'ORDER',
      relatedId: this.order,
      relatedNumber: this.taskId,
      priority: exception.severity === 'CRITICAL' ? 'URGENT' : 'HIGH'
    },
    [this.supervisedBy || await this.getSupervisorId()]
  );
};

/**
 * Notify client of status change
 */
PackagingTaskSchema.methods.notifyClient = async function(
  status: 'PACKAGE_READY' | 'DISPATCHED' | 'DELIVERED' | 'DELAY',
  exception?: IPackagingException
): Promise<void> {
  const order = await mongoose.model('Order').findById(this.order).populate('client');
  const messages: Record<string, string> = {
    PACKAGE_READY: `Your order ${order.orderNumber} is packed and ready for delivery.`,
    DISPATCHED: `Your order ${order.orderNumber} has been dispatched! Track: ${this.deliveryTracking?.trackingNumber}`,
    DELIVERED: `Your order ${order.orderNumber} has been delivered. Thank you for your business!`,
    DELAY: `Update on order ${order.orderNumber}: ${exception?.description}. We apologize for the delay.`
  };
  
  // Send via Messaging module
  const Message = mongoose.model('Message');
  const thread = await mongoose.model('MessageThread').getOrCreateForContext(
    'CLIENT',
    { relatedTo: 'ORDER', relatedId: this.order, relatedNumber: order.orderNumber },
    [{ participantType: 'CLIENT', participantId: order.client._id, name: order.client.name }]
  );
  
  const msg = new Message({
    thread: thread._id,
    from: { type: 'SYSTEM', id: new Types.ObjectId(), name: 'System' },
    body: messages[status],
    context: { relatedTo: 'ORDER', relatedId: this.order, priority: 'NORMAL' },
    external: { sentVia: 'WHATSAPP_API' }
  });
  
  await msg.send('WHATSAPP_API');
  
  // Update handoff record
  if (this.stages.handoff) {
    this.stages.handoff.clientNotified = true;
    this.stages.handoff.notificationSentAt = new Date();
  }
};

/**
 * Request client feedback
 */
PackagingTaskSchema.methods.requestClientFeedback = async function(): Promise<void> {
  // Send feedback request 24 hours after delivery
  setTimeout(async () => {
    // Implementation would schedule this properly
  }, 24 * 60 * 60 * 1000);
};

/**
 * Get supervisor ID
 */
PackagingTaskSchema.methods.getSupervisorId = async function(): Promise<Types.ObjectId> {
  // Default to Gilbert or first admin
  const Staff = mongoose.model('Staff');
  const supervisor = await Staff.findOne({ 'role.name': { $in: ['GILBERT', 'ADMIN'] } });
  return supervisor?._id || new Types.ObjectId();
};

// ----------------------------------------------------------------------------
// STATICS
// ----------------------------------------------------------------------------

/**
 * Create packaging task from confirmed order
 */
PackagingTaskSchema.statics.createFromOrder = async function(
  orderId: Types.ObjectId,
  documentId: Types.ObjectId,
  createdBy: Types.ObjectId
): Promise<IPackagingTask> {
  const Order = mongoose.model('Order');
  const order = await Order.findById(orderId);
  
  // Determine priority
  let priority: PackagingPriority = 'NORMAL';
  if (order.requestedDeliveryDate < new Date(Date.now() + 24 * 60 * 60 * 1000)) {
    priority = 'URGENT';
  } else if (order.total > 100000) {
    priority = 'HIGH';
  }
  
  // Calculate deadline
  const deadline = order.promisedDeliveryDate || new Date(Date.now() + 48 * 60 * 60 * 1000);
  
  const taskId = await this.generateTaskId();
  
  const task = new this({
    taskId,
    order: orderId,
    document: documentId,
    priority,
    scheduledFor: new Date(),
    deadline,
    stages: {
      preparation: { status: 'PENDING', itemsGathered: [] },
      verification: { status: 'PENDING', itemChecks: [], allItemsVerified: false },
      labeling: { status: 'PENDING' },
      handoff: { status: 'PENDING', handoffMethod: 'INTERNAL_DRIVER' }
    },
    quality: {},
    createdBy
  });
  
  await task.save();
  
  // Update order
  await Order.findByIdAndUpdate(orderId, { status: 'PACKING' });
  
  // Notify packing team
  // await notifyPackingTeam(task);
  
  return task;
};

/**
 * Generate next task ID
 */
PackagingTaskSchema.statics.generateTaskId = async function(): Promise<string> {
  const year = new Date().getFullYear();
  const last = await this.findOne(
    { taskId: { $regex: `^PKG-${year}` } },
    { taskId: 1 },
    { sort: { taskId: -1 } }
  );
  
  let seq = 1;
  if (last) {
    const match = last.taskId.match(/PKG-\d{4}-(\d+)/);
    if (match) seq = parseInt(match[1]) + 1;
  }
  
  return `PKG-${year}-${String(seq).padStart(6, '0')}`;
};

/**
 * Get packing queue
 */
PackagingTaskSchema.statics.getQueue = async function(
  stationId?: string,
  status?: PackagingStatus
): Promise<IPackagingTask[]> {
  const query: any = {};
  if (status) query.overallStatus = status;
  if (stationId) query['stages.preparation.location'] = stationId;
  
  return this.find(query)
    .sort({ priority: -1, deadline: 1 })
    .populate('order', 'orderNumber client total')
    .populate('assignedTo', 'firstName lastName');
};

/**
 * Get tasks requiring attention
 */
PackagingTaskSchema.statics.getRequiringAttention = async function(): Promise<IPackagingTask[]> {
  const thirtyMinutesFromNow = new Date(Date.now() + 30 * 60000);
  
  return this.find({
    $or: [
      // Urgent tasks not started
      { priority: 'URGENT', overallStatus: 'QUEUED' },
      // Deadline approaching
      { deadline: { $lt: thirtyMinutesFromNow }, overallStatus: { $nin: ['DELIVERED', 'EXCEPTION'] } },
      // Active exceptions
      { overallStatus: 'EXCEPTION' },
      // Overdue
      { deadline: { $lt: new Date() }, overallStatus: { $ne: 'DELIVERED' } }
    ]
  }).populate('order', 'orderNumber');
};

/**
 * Get performance metrics
 */
PackagingTaskSchema.statics.getMetrics = async function(
  startDate: Date,
  endDate: Date
): Promise<{
  totalTasks: number;
  averagePackingTime: number;
  accuracyRate: number;
  exceptionRate: number;
  onTimeDeliveryRate: number;
}> {
  const tasks = await this.find({
    createdAt: { $gte: startDate, $lte: endDate },
    overallStatus: 'DELIVERED'
  });
  
  const total = tasks.length;
  if (total === 0) return { totalTasks: 0, averagePackingTime: 0, accuracyRate: 0, exceptionRate: 0, onTimeDeliveryRate: 0 };
  
  const avgTime = tasks.reduce((sum: any, t: { quality: { packingTimeMinutes: any; }; }) => sum + (t.quality.packingTimeMinutes || 0), 0) / total;
  const accuracy = tasks.filter((t: { quality: { accuracyScore: any; }; }) => (t.quality.accuracyScore || 0) === 100).length / total * 100;
  const exceptions = tasks.filter((t: { exceptions: string | any[]; }) => t.exceptions.length > 0).length / total * 100;
  const onTime = tasks.filter((t: { completedAt: any; deadline: number; }) => (t.completedAt || new Date()) <= t.deadline).length / total * 100;
  
  return {
    totalTasks: total,
    averagePackingTime: Math.round(avgTime),
    accuracyRate: Math.round(accuracy),
    exceptionRate: Math.round(exceptions),
    onTimeDeliveryRate: Math.round(onTime)
  };
};

// ----------------------------------------------------------------------------
// MIDDLEWARE
// ----------------------------------------------------------------------------

PackagingTaskSchema.pre('save', function(next) {
  // Validate stage progression
  if (this.stages.verification.status === 'COMPLETED' && !this.stages.verification.allItemsVerified) {
    return (new Error('Cannot complete verification without all items verified'));
  }
  
  // Calculate quality metrics on completion
  if (this.isModified('overallStatus') && this.overallStatus === 'DELIVERED') {
    this.quality.packingTimeMinutes = Math.round(
      (this.completedAt!.getTime() - this.createdAt.getTime()) / 60000
    );
  }
  
});

// ----------------------------------------------------------------------------
// MODEL EXPORTS
// ----------------------------------------------------------------------------

export const PackagingTask = mongoose.model<IPackagingTask>('PackagingTask', PackagingTaskSchema);
export const PackingStation = mongoose.model<IPackingStation>('PackingStation', PackingStationSchema);
export const DeliveryPoint = mongoose.model<IDeliveryPoint>('DeliveryPoint', DeliveryPointSchema);

export default { PackagingTask, PackingStation, DeliveryPoint };

// ============================================================================
// INTEGRATION EXAMPLES
// ============================================================================

/**
 * ORDER CONFIRMATION → PACKAGING:
 * 
 * // When order is confirmed
 * order.on('confirmed', async (order) => {
 *   const invoice = await FinancialDocument.createFromOrder(order);
 *   await invoice.issue(staffId);
 *   
 *   // Auto-create packaging task
 *   const task = await PackagingTask.createFromOrder(
 *     order._id,
 *     invoice._id,
 *     staffId
 *   );
 *   
 *   console.log(`Packaging task ${task.taskId} created`);
 * });
 */

/**
 * PACKING WORKFLOW:
 * 
 * // George starts packing
 * const task = await PackagingTask.findOne({ taskId: 'PKG-2024-001234' });
 * await task.startPreparation(george._id, 'PACK-01');
 * 
 * // Gather items
 * for (const item of order.items) {
 *   task.recordGatheredItem({
 *     product: item.product,
 *     sku: item.sku,
 *     name: item.name,
 *     quantityRequired: item.quantity,
 *     quantityGathered: item.quantity,
 *     location: await getProductLocation(item.sku),
 *     gatheredBy: george._id
 *   }, george._id);
 * }
 * 
 * // Complete preparation
 * await task.completePreparation(george._id);
 * 
 * // Start verification (different staff or supervisor)
 * const result = await task.verifyItem({
 *   product: item.product,
 *   sku: scannedSku,
 *   name: productName,
 *   photo: capturedPhoto,
 *   quantityVerified: 5,
 *   scanDevice: 'SCANNER-01'
 * }, supervisor._id);
 * 
 * if (!result.success) {
 *   // LOCKED - cannot proceed until resolved
 *   console.log(result.message); // "MISMATCH DETECTED!"
 * }
 * 
 * // After all items verified
 * await task.completeVerification(supervisor._id, {
 *   boxType: 'LARGE-BOX',
 *   weight: 12.5,
 *   dimensions: { length: 40, width: 30, height: 25 },
 *   fragile: true,
 *   cushioning: 'Bubble wrap'
 * }, packagePhoto);
 * 
 * // Generate and verify labels
 * await task.scanLabelConfirmation(george._id, 'TRK-2024-001234');
 * await task.confirmLabelAffixed(george._id, labelPhoto);
 * 
 * // Handoff to delivery
 * await task.handoff({
 *   method: 'INTERNAL_DRIVER',
 *   handedTo: driver._id,
 *   vehicleInfo: 'KBC 123X',
 *   confirmationPhoto: handoffPhoto,
 *   gpsLocation: { lat: -1.2921, lng: 36.8219 }
 * }, george._id);
 * 
 * // Driver delivers
 * await task.confirmDelivery({
 *   deliveredAt: new Date(),
 *   recipientName: 'John Doe',
 *   signature: signatureData,
 *   photo: deliveryPhoto,
 *   gpsLocation: { lat: -1.2921, lng: 36.8219 }
 * }, driver._id);
 */

/**
 * EXCEPTION HANDLING:
 * 
 * // Stock shortage during preparation
 * await task.createException(
 *   'STOCK_SHORTAGE',
 *   'SKU-123 only 3 available, need 5',
 *   'HIGH',
 *   george._id
 * );
 * 
 * // Gilbert resolves by sourcing from alternative supplier
 * await task.resolveMismatch(
 *   exception._id,
 *   'SOURCE_ALTERNATIVE',
 *   gilbert._id,
 *   'Sourced from Supplier B, 2 units arriving tomorrow'
 * );
 */

/**
 * DASHBOARD QUERIES:
 * 
 * // Real-time packing status
 * const queue = await PackagingTask.getQueue('PACK-01', 'PREPARING');
 * const urgent = await PackagingTask.getQueue(undefined, 'QUEUED');
 * 
 * // Exceptions requiring attention
 * const problems = await PackagingTask.getRequiringAttention();
 * 
 * // Performance metrics
 * const metrics = await PackagingTask.getMetrics(
 *   new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
 *   new Date()
 * );
 * 
 * console.log(`Accuracy: ${metrics.accuracyRate}%`); // Target: 100%
 * console.log(`Exception rate: ${metrics.exceptionRate}%`); // Target: <2%
 */

/**
 * DELIVERY POINT MANAGEMENT:
 * 
 * // Client has multiple locations
 * const shopA = await DeliveryPoint.create({
 *   client: clientId,
 *   name: 'Main Shop - CBD',
 *   type: 'OWN_SHOP',
 *   address: { street: '123 Moi Avenue', city: 'Nairobi' },
 *   contact: { name: 'Manager', phone: '254712345678' },
 *   isDefault: true
 * });
 * 
 * const warehouse = await DeliveryPoint.create({
 *   client: clientId,
 *   name: 'Warehouse - Mombasa Road',
 *   type: 'WAREHOUSE',
 *   address: { street: 'Industrial Area Plot 45', city: 'Nairobi' },
 *   access: {
 *     gateCode: '1234',
 *     deliveryHours: { monday: { start: '08:00', end: '16:00' } }
 *   }
 * });
 * 
 * // Use specific location for order
 * const task = await PackagingTask.createFromOrder(order._id, invoice._id, staffId);
 * // Label will use: warehouse.name, warehouse.address, warehouse.contact
 */
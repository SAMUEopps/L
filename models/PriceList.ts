// ============================================================================
// PRICE LIST MODULE
// ============================================================================
// Core Purpose: Single source of truth for all sellable items
// Interconnections: 
//   - Feeds into Orders (price lookup, stock validation)
//   - Referenced by Documents (line item details)
//   - Stock updates trigger Packaging workflow
//   - Dashboard aggregates for inventory alerts
// ============================================================================

import mongoose, { Schema, Document, Types } from 'mongoose';

// ----------------------------------------------------------------------------
// TYPE DEFINITIONS
// ----------------------------------------------------------------------------

/**
 * Price tiers for different client categories
 * - retail: Standard walk-in customers
 * - wholesale: Bulk buyers with volume discounts
 * - special: Negotiated rates for VIP/contract clients
 */
export interface IPricingTiers {
  retail: number;
  wholesale: number;
  special: number;
}

/**
 * Price change audit record
 * Immutable history for dispute resolution and margin analysis
 */
export interface IPriceHistoryEntry {
  oldPrice: number;
  newPrice: number;
  tier: 'retail' | 'wholesale' | 'special'; // Which tier was changed
  changedBy: Types.ObjectId;               // Staff member who made change
  changedAt: Date;
  reason: string;                          // Business justification
}

/**
 * Product document interface
 * The master catalog entry for every sellable item
 */
export interface IProduct extends Document {
  // --- Identity ---
  sku: string;                    // Stock Keeping Unit - scannable unique ID
  name: string;
  description?: string;
  category: string;               // e.g., "Stationery", "Electronics", "Services"
  photos: string[];              // URLs to product images (multiple angles)
  
  // --- Pricing Tiers ---
  pricing: IPricingTiers;          // Three-tier pricing structure
  
  // --- Cost Tracking ---
  costPrice: number;             // For profit margin calculations
  supplier?: Types.ObjectId;      // Link to supplier/vendor record
  
  // --- Stock Management ---
  stockQuantity: number;         // Current available stock
  reorderLevel: number;          // Alert threshold for low stock
  
  // --- Audit & History ---
  priceHistory: IPriceHistoryEntry[];  // Immutable price change log
  
  // --- Status ---
  isActive: boolean;             // Soft delete - false = discontinued
  createdAt: Date;
  updatedAt: Date;               // Auto-managed by Mongoose

  getPriceForTier(tier: 'retail' | 'wholesale' | 'special'): number;
  reserveStock(quantity: number): Promise<boolean>;
  releaseStock(quantity: number): Promise<void>;
}

// ----------------------------------------------------------------------------
// SCHEMA DEFINITION
// ----------------------------------------------------------------------------

const PriceHistorySchema = new Schema<IPriceHistoryEntry>({
  oldPrice: {
    type: Number,
    required: true,
    min: 0
  },
  newPrice: {
    type: Number,
    required: true,
    min: 0
  },
  tier: {
    type: String,
    enum: ['retail', 'wholesale', 'special'],
    required: true
  },
  changedBy: {
    type: Schema.Types.ObjectId,
    ref: 'Staff',              // Links to Staff module
    required: true
  },
  changedAt: {
    type: Date,
    default: Date.now
  },
  reason: {
    type: String,
    required: true,
    trim: true,
    maxlength: 500
  }
}, { _id: true });              // Each history entry gets its own ID

const ProductSchema = new Schema<IProduct>({
  // --- Identity ---
  sku: {
    type: String,
    required: true,
    unique: true,              // Universal identifier across all modules
    index: true,               // Fast lookup for scanning operations
    trim: true,
    uppercase: true,           // Normalize SKUs to uppercase
    match: /^[A-Z0-9-]+$/      // Alphanumeric with hyphens only
  },
  
  name: {
    type: String,
    required: true,
    trim: true,
    index: true,               // Enable text search
    maxlength: 200
  },
  
  description: {
    type: String,
    trim: true,
    maxlength: 2000
  },
  
  category: {
    type: String,
    required: true,
    index: true,               // Filter by category in dashboard
    trim: true
  },
  
  photos: [{
    type: String,
    validate: {
      validator: (v: string) => /^https?:\/\/.+/.test(v),
      message: 'Photo must be a valid URL'
    }
  }],

  // --- Pricing Tiers ---
  pricing: {
    retail: {
      type: Number,
      required: true,
      min: 0,
      default: 0
    },
    wholesale: {
      type: Number,
      required: true,
      min: 0,
      default: 0
    },
    special: {
      type: Number,
      required: true,
      min: 0,
      default: 0
    }
  },

  // --- Cost Tracking ---
  costPrice: {
    type: Number,
    required: true,
    min: 0,
    default: 0
  },
  
  supplier: {
    type: Schema.Types.ObjectId,
    ref: 'Supplier',             // Links to Supplier module (if exists)
    index: true
  },

  // --- Stock Management ---
  stockQuantity: {
    type: Number,
    required: true,
    min: 0,
    default: 0
  },
  
  reorderLevel: {
    type: Number,
    required: true,
    min: 0,
    default: 10               // Alert when stock drops below this
  },

  // --- Audit & History ---
  priceHistory: [PriceHistorySchema],  // Embedded subdocuments for atomicity

  // --- Status ---
  isActive: {
    type: Boolean,
    default: true,
    index: true                // Filter active products in queries
  }

}, {
  timestamps: true,             // Auto-create createdAt and updatedAt
  toJSON: { virtuals: true },  // Include virtuals in JSON output
  toObject: { virtuals: true }
});

// ----------------------------------------------------------------------------
// INDEXES FOR PERFORMANCE
// ----------------------------------------------------------------------------

// Compound index for common dashboard queries
ProductSchema.index({ category: 1, isActive: 1, stockQuantity: 1 });

// Text search across name and description
ProductSchema.index({ name: 'text', description: 'text' });

// Stock alert index (for dashboard notifications)
ProductSchema.index({ stockQuantity: 1, reorderLevel: 1, isActive: 1 });

// ----------------------------------------------------------------------------
// VIRTUALS (Computed Properties)
// ----------------------------------------------------------------------------

/**
 * Calculate profit margin for retail tier
 * Used in dashboard analytics
 */
ProductSchema.virtual('retailMargin').get(function(this: IProduct) {
  if (this.costPrice === 0) return 0;
  return ((this.pricing.retail - this.costPrice) / this.costPrice) * 100;
});

/**
 * Check if stock is below reorder level
 * Used for dashboard alerts and packaging workflow
 */
ProductSchema.virtual('isLowStock').get(function(this: IProduct) {
  return this.stockQuantity <= this.reorderLevel;
});

/**
 * Get current stock status label
 */
ProductSchema.virtual('stockStatus').get(function(this: IProduct) {
  if (this.stockQuantity === 0) return 'out-of-stock';
  if (this.stockQuantity <= this.reorderLevel) return 'low-stock';
  return 'in-stock';
});

// ----------------------------------------------------------------------------
// METHODS (Instance Methods)
// ----------------------------------------------------------------------------

/**
 * Get price for specific client tier
 * Used by Orders module to determine correct pricing
 */
ProductSchema.methods.getPriceForTier = function(
  tier: 'retail' | 'wholesale' | 'special'
): number {
  return this.pricing[tier];
};

/**
 * Check if requested quantity is available
 * Used by Orders module for stock validation
 */
ProductSchema.methods.hasStock = function(quantity: number): boolean {
  return this.stockQuantity >= quantity;
};

/**
 * Reserve stock for an order (decrement available)
 * Called when order is CONFIRMED
 * Returns true if successful, false if insufficient stock
 */
ProductSchema.methods.reserveStock = async function(
  quantity: number
): Promise<boolean> {
  if (!this.hasStock(quantity)) return false;
  
  this.stockQuantity -= quantity;
  await this.save();
  return true;
};

/**
 * Release reserved stock (order cancelled)
 * Returns stock to available pool
 */
ProductSchema.methods.releaseStock = async function(
  quantity: number
): Promise<void> {
  this.stockQuantity += quantity;
  await this.save();
};

// ----------------------------------------------------------------------------
// STATICS (Model-Level Methods)
// ----------------------------------------------------------------------------

/**
 * Find products with low stock for dashboard alerts
 */
ProductSchema.statics.findLowStock = function() {
  return this.find({
    $expr: { $lte: ['$stockQuantity', '$reorderLevel'] },
    isActive: true
  }).sort({ stockQuantity: 1 });
};

/**
 * Search products by name/SKU (for order entry)
 */
ProductSchema.statics.search = function(query: string) {
  return this.find(
    { $text: { $search: query }, isActive: true },
    { score: { $meta: 'textScore' } }
  ).sort({ score: { $meta: 'textScore' } }).limit(20);
};

/**
 * Get price history for a date range
 * Used for margin analysis reports
 */
ProductSchema.statics.getPriceHistory = function(
  productId: string,
  startDate: Date,
  endDate: Date
) {
  return this.findById(productId).select('priceHistory').then((doc: { priceHistory: any[]; }) => {
    if (!doc) return [];
    return doc.priceHistory.filter(
      entry => entry.changedAt >= startDate && entry.changedAt <= endDate
    );
  });
};

// ----------------------------------------------------------------------------
// MIDDLEWARE (Hooks)
// ----------------------------------------------------------------------------

/**
 * Pre-save hook to track price changes
 * Automatically logs to priceHistory when pricing changes
 */
/*ProductSchema.pre('save', async function(next) {
  if (!this.isModified('pricing')) return next();
  
  // Skip for new documents (no previous state to compare)
  if (this.isNew) return next();
  
  try {
    // Fetch previous state
    const previous = await (this.constructor as any).findById(this._id);
    if (!previous) return next();
    
    const tiers: ('retail' | 'wholesale' | 'special')[] = ['retail', 'wholesale', 'special'];
    
    // Check each tier for changes
    for (const tier of tiers) {
      const oldPrice = previous.pricing[tier];
      const newPrice = this.pricing[tier];
      
      if (oldPrice !== newPrice) {
        // Add to history (would need current user from context in real implementation)
        this.priceHistory.push({
          oldPrice,
          newPrice,
          tier,
          changedBy: new Types.ObjectId(), // Placeholder - set via middleware context
          changedAt: new Date(),
          reason: 'System update' // Should be provided by calling code
        } as IPriceHistoryEntry);
      }
    }
    
    next();
  } catch (error) {
    next(error as Error);
  }
});*/

ProductSchema.pre('save', async function() {
  if (!this.isModified('pricing')) return; // early return

  if (this.isNew) return;

  // Fetch previous document
  const previous = await (this.constructor as any).findById(this._id);
  if (!previous) return;

  const tiers: ('retail' | 'wholesale' | 'special')[] = ['retail', 'wholesale', 'special'];

  for (const tier of tiers) {
    const oldPrice = previous.pricing[tier];
    const newPrice = this.pricing[tier];

    if (oldPrice !== newPrice) {
      this.priceHistory.push({
        oldPrice,
        newPrice,
        tier,
        changedBy: new Types.ObjectId(),
        changedAt: new Date(),
        reason: 'System update'
      } as IPriceHistoryEntry);
    }
  }
});


// ----------------------------------------------------------------------------
// MODEL EXPORT
// ----------------------------------------------------------------------------

export const Product = mongoose.model<IProduct>('Product', ProductSchema);

// Also export as default for convenience
export default Product;

// ============================================================================
// USAGE EXAMPLES & INTEGRATION NOTES
// ============================================================================

/**
 * ORDERS MODULE INTEGRATION:
 * 
 * // Get price for client category
 * const product = await Product.findOne({ sku: 'PAPER-A4-500' });
 * const price = product.getPriceForTier(client.category); // 'wholesale'
 * 
 * // Validate stock before adding to order
 * if (!product.hasStock(quantity)) {
 *   throw new Error('Insufficient stock');
 * }
 * 
 * // Reserve when order confirmed
 * await product.reserveStock(quantity);
 */

/**
 * DASHBOARD INTEGRATION:
 * 
 * // Low stock alerts
 * const alerts = await Product.findLowStock();
 * 
 * // Category breakdown
 * const byCategory = await Product.aggregate([
 *   { $match: { isActive: true } },
 *   { $group: { _id: '$category', count: { $sum: 1 }, value: { $sum: '$stockQuantity' } } }
 * ]);
 */

/**
 * PACKAGING MODULE INTEGRATION:
 * 
 * // Verify product exists and is active
 * const product = await Product.findOne({ sku: scannedSku, isActive: true });
 * if (!product) throw new Error('Invalid SKU');
 * 
 * // Check stock status
 * if (product.isLowStock) {
 *   notifyManager(`Low stock alert: ${product.name}`);
 * }
 */
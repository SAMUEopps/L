// app/api/products/[id]/route.ts

/**
 * SINGLE PRODUCT API
 * 
 * GET    /api/products/:id - Get product details
 * PATCH  /api/products/:id - Update product
 * DELETE /api/products/:id - Deactivate product
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Product } from '@/lib/models/PriceList';
import { Order } from '@/lib/models/Order';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

// ============================================================================
// GET /api/products/:id - Get single product
// ============================================================================

/**
 * @route   GET /api/products/:id
 * @desc    Get product details by ID
 * @access  All authenticated staff
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     product: IProduct,
 *     stockStatus: string,
 *     margins: {
 *       retail: number,
 *       wholesale: number,
 *       special: number
 *     }
 *   }
 * }
 */
export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const product = await Product.findById(params.id)
      .populate('supplier', 'name contactPerson phone email');

    if (!product) {
      return errorResponse('Product not found', 404);
    }

    // Calculate margins
    const margins = {
      retail: product.costPrice > 0 
        ? ((product.pricing.retail - product.costPrice) / product.costPrice * 100).toFixed(1)
        : 0,
      wholesale: product.costPrice > 0
        ? ((product.pricing.wholesale - product.costPrice) / product.costPrice * 100).toFixed(1)
        : 0,
      special: product.costPrice > 0
        ? ((product.pricing.special - product.costPrice) / product.costPrice * 100).toFixed(1)
        : 0
    };

    return successResponse({
      product,
      stockStatus: getStockStatus(product.stockQuantity, product.reorderLevel),
      isLowStock: product.stockQuantity <= product.reorderLevel && product.stockQuantity > 0,
      margins,
      priceHistory: product.priceHistory.slice(-5) // Last 5 changes
    });

  } catch (error: any) {
    console.error('Error fetching product:', error);
    return errorResponse(error.message || 'Failed to fetch product', 500);
  }
}

// ============================================================================
// PATCH /api/products/:id - Update product
// ============================================================================

/**
 * @route   PATCH /api/products/:id
 * @desc    Update product details and pricing
 * @access  Operations (Gilbert), Admin
 * 
 * @body    {
 *            name?: string,
 *            description?: string,
 *            category?: string,
 *            photos?: string[],
 *            pricing?: {
 *              retail?: number,
 *              wholesale?: number,
 *              special?: number
 *            },
 *            costPrice?: number,
 *            supplier?: string,
 *            stockQuantity?: number,
 *            reorderLevel?: number,
 *            isActive?: boolean,
 *            reason?: string (required if pricing changes)
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     product: IProduct,
 *     priceChanges: Array<{ tier, oldPrice, newPrice }>
 *   }
 * }
 * 
 * @critical Price changes do NOT affect confirmed orders (immutability)
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    // Authorization
    if (!['operations', 'admin', 'manager'].includes(session.user.role)) {
      return errorResponse('Only operations staff can update products', 403);
    }

    const product = await Product.findById(params.id);
    if (!product) {
      return errorResponse('Product not found', 404);
    }

    const body = await request.json();
    const updates: any = {};
    const priceChanges: Array<{ tier: string; oldPrice: number; newPrice: number }> = [];

    // Track if pricing is being modified
    const isPricingChange = body.pricing && (
      (body.pricing.retail !== undefined && body.pricing.retail !== product.pricing.retail) ||
      (body.pricing.wholesale !== undefined && body.pricing.wholesale !== product.pricing.wholesale) ||
      (body.pricing.special !== undefined && body.pricing.special !== product.pricing.special)
    );

    // Require reason for price changes
    if (isPricingChange && !body.reason) {
      return errorResponse('Reason is required when changing prices', 400);
    }

    // Handle pricing updates with history tracking
    if (body.pricing) {
      const tiers: ('retail' | 'wholesale' | 'special')[] = ['retail', 'wholesale', 'special'];
      
      for (const tier of tiers) {
        if (body.pricing[tier] !== undefined) {
          const oldPrice = product.pricing[tier];
          const newPrice = body.pricing[tier];

          // Validate new price >= cost price
          if (newPrice < product.costPrice) {
            return errorResponse(
              `New ${tier} price (${newPrice}) cannot be below cost price (${product.costPrice})`,
              400
            );
          }

          if (oldPrice !== newPrice) {
            // Add to price history
            product.priceHistory.push({
              oldPrice,
              newPrice,
              tier,
              changedBy: new Types.ObjectId(session.user.id),
              changedAt: new Date(),
              reason: body.reason
            } as any);

            priceChanges.push({ tier, oldPrice, newPrice });
          }
        }
      }

      // Merge pricing updates
      updates.pricing = {
        retail: body.pricing.retail ?? product.pricing.retail,
        wholesale: body.pricing.wholesale ?? product.pricing.wholesale,
        special: body.pricing.special ?? product.pricing.special
      };
    }

    // Other field updates
    if (body.name) updates.name = body.name.trim();
    if (body.description !== undefined) updates.description = body.description?.trim();
    if (body.category) updates.category = body.category.trim();
    if (body.photos) updates.photos = body.photos;
    if (body.costPrice !== undefined) {
      // Validate existing prices >= new cost price
      const minPrice = Math.min(
        updates.pricing?.retail || product.pricing.retail,
        updates.pricing?.wholesale || product.pricing.wholesale,
        updates.pricing?.special || product.pricing.special
      );
      if (minPrice < body.costPrice) {
        return errorResponse(
          'New cost price cannot exceed existing selling prices',
          400
        );
      }
      updates.costPrice = body.costPrice;
    }
    if (body.supplier) updates.supplier = new Types.ObjectId(body.supplier);
    if (body.stockQuantity !== undefined) updates.stockQuantity = body.stockQuantity;
    if (body.reorderLevel !== undefined) updates.reorderLevel = body.reorderLevel;
    if (body.isActive !== undefined) updates.isActive = body.isActive;

    // Apply updates
    Object.assign(product, updates);
    await product.save();

    // Log activity
    if (priceChanges.length > 0) {
      console.log(`[Activity] PRICE_UPDATED: ${product.sku} by ${session.user.id}`, priceChanges);
      
      // Notify active draft orders (they'll see new prices on next add)
      try {
        await fetch(`${process.env.NEXT_PUBLIC_API_URL}/api/orders/_price-change`, {
          method: 'POST',
          headers: { 
            'Content-Type': 'application/json',
            'X-Internal-API-Key': process.env.INTERNAL_API_KEY || ''
          },
          body: JSON.stringify({
            productId: product._id,
            sku: product.sku,
            priceChanges,
            reason: body.reason
          })
        });
      } catch (err) {
        console.log('Order notification failed (non-critical):', err);
      }
    }

    const populatedProduct = await Product.findById(product._id)
      .populate('supplier', 'name');

    return successResponse({
      product: populatedProduct,
      priceChanges: priceChanges.length > 0 ? priceChanges : undefined,
      message: priceChanges.length > 0 
        ? `Product updated. ${priceChanges.length} price change(s) recorded.`
        : 'Product updated successfully'
    });

  } catch (error: any) {
    console.error('Error updating product:', error);
    return errorResponse(error.message || 'Failed to update product', 500);
  }
}

// ============================================================================
// DELETE /api/products/:id - Deactivate product
// ============================================================================

/**
 * @route   DELETE /api/products/:id
 * @desc    Deactivate product (soft delete)
 * @access  Admin only
 * 
 * @errors  409 - Product used in active orders
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    if (session.user.role !== 'admin') {
      return errorResponse('Only administrators can delete products', 403);
    }

    const product = await Product.findById(params.id);
    if (!product) {
      return errorResponse('Product not found', 404);
    }

    // Check if product is used in any active (non-completed/cancelled) orders
    const activeOrders = await Order.countDocuments({
      'items.product': new Types.ObjectId(params.id),
      status: { $nin: ['COMPLETED', 'CANCELLED'] }
    });

    if (activeOrders > 0) {
      return errorResponse(
        `Cannot deactivate: Product is used in ${activeOrders} active order(s)`,
        409,
        { activeOrders }
      );
    }

    // Soft delete
    product.isActive = false;
    await product.save();

    // Log activity
    console.log(`[Activity] PRODUCT_DEACTIVATED: ${product.sku} by ${session.user.id}`);

    return successResponse({
      message: `Product ${product.sku} deactivated successfully`,
      deactivatedId: params.id
    });

  } catch (error: any) {
    console.error('Error deactivating product:', error);
    return errorResponse(error.message || 'Failed to deactivate product', 500);
  }
}

function getStockStatus(quantity: number, reorderLevel: number): string {
  if (quantity === 0) return 'out-of-stock';
  if (quantity <= reorderLevel) return 'low-stock';
  return 'in-stock';
}
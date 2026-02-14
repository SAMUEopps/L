// app/api/products/[id]/stock/route.ts

/**
 * PRODUCT STOCK API
 * 
 * GET  /api/products/:id/stock?quantity=50 - Check stock availability
 * POST /api/products/:id/stock - Update stock quantity (admin/operations)
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Product } from '@/lib/models/PriceList';
import { successResponse, errorResponse } from '@/lib/utils/api-response';

// ============================================================================
// GET /api/products/:id/stock - Check stock availability
// ============================================================================

/**
 * @route   GET /api/products/:id/stock
 * @desc    Check if requested quantity is available
 * @access  All authenticated staff
 * 
 * @query   quantity: number (required)
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     available: boolean,
 *     requested: number,
 *     availableStock: number,
 *     canFulfill: boolean,
 *     shortage?: number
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

    const { searchParams } = new URL(request.url);
    const requested = parseInt(searchParams.get('quantity') || '0');

    if (!requested || requested < 1) {
      return errorResponse('quantity query parameter is required and must be positive', 400);
    }

    const product = await Product.findById(params.id);

    if (!product || !product.isActive) {
      return errorResponse('Product not found', 404);
    }

    const available = product.stockQuantity >= requested;
    const shortage = available ? 0 : requested - product.stockQuantity;

    return successResponse({
      available,
      requested,
      availableStock: product.stockQuantity,
      canFulfill: available,
      shortage: shortage > 0 ? shortage : undefined,
      stockStatus: product.stockQuantity === 0 ? 'out-of-stock' :
        product.stockQuantity <= product.reorderLevel ? 'low-stock' : 'in-stock'
    });

  } catch (error: any) {
    console.error('Error checking stock:', error);
    return errorResponse(error.message || 'Failed to check stock', 500);
  }
}

// ============================================================================
// POST /api/products/:id/stock - Update stock quantity
// ============================================================================

/**
 * @route   POST /api/products/:id/stock
 * @desc    Update stock quantity (stock receipt, adjustment)
 * @access  Operations, Admin
 * 
 * @body    {
 *            quantity: number,      // New total OR adjustment
 *            type: 'set' | 'adjust' | 'receive',
 *            reason: string,
 *            reference?: string     // PO number, adjustment ID, etc.
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     product: IProduct,
 *     previousStock: number,
 *     newStock: number,
 *     change: number
 *   }
 * }
 */
export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    if (!['operations', 'admin', 'manager'].includes(session.user.role)) {
      return errorResponse('Only operations staff can adjust stock', 403);
    }

    const product = await Product.findById(params.id);
    if (!product) {
      return errorResponse('Product not found', 404);
    }

    const body = await request.json();

    if (!body.quantity === undefined || !body.type || !body.reason) {
      return errorResponse('quantity, type, and reason are required', 400);
    }

    const previousStock = product.stockQuantity;
    let newStock: number;
    let change: number;

    switch (body.type) {
      case 'set':
        newStock = body.quantity;
        change = newStock - previousStock;
        break;
      case 'adjust':
        newStock = previousStock + body.quantity;
        change = body.quantity;
        break;
      case 'receive':
        newStock = previousStock + body.quantity;
        change = body.quantity;
        break;
      default:
        return errorResponse('Invalid type. Must be: set, adjust, or receive', 400);
    }

    // Validate new stock >= 0
    if (newStock < 0) {
      return errorResponse('Stock cannot be negative', 400);
    }

    product.stockQuantity = newStock;
    await product.save();

    // Log stock movement
    console.log(`[Stock] ${product.sku}: ${previousStock} → ${newStock} (${change > 0 ? '+' : ''}${change}) by ${session.user.id}`);

    // Check for alerts
    if (previousStock > product.reorderLevel && newStock <= product.reorderLevel) {
      // Crossed below reorder level
      try {
        await fetch(`${process.env.NEXT_PUBLIC_API_URL}/api/dashboard/alert`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: 'LOW_STOCK',
            productId: product._id,
            sku: product.sku,
            currentStock: newStock,
            reorderLevel: product.reorderLevel
          })
        });
      } catch (err) {
        console.log('Alert failed:', err);
      }
    }

    return successResponse({
      product: {
        _id: product._id,
        sku: product.sku,
        name: product.name,
        stockQuantity: product.stockQuantity
      },
      previousStock,
      newStock,
      change,
      stockStatus: newStock === 0 ? 'out-of-stock' :
        newStock <= product.reorderLevel ? 'low-stock' : 'in-stock',
      message: `Stock updated: ${previousStock} → ${newStock}`
    });

  } catch (error: any) {
    console.error('Error updating stock:', error);
    return errorResponse(error.message || 'Failed to update stock', 500);
  }
}
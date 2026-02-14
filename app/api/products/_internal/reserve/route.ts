// app/api/products/_internal/reserve/route.ts

/**
 * INTERNAL STOCK RESERVE API
 * 
 * POST /api/products/_internal/reserve
 * Internal API for reserving stock when orders are confirmed
 * Not for direct client use - called by Orders module
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { Product } from '@/lib/models/PriceList';
import { successResponse, errorResponse } from '@/lib/utils/api-response';

/**
 * @route   POST /api/products/_internal/reserve
 * @desc    Reserve stock for an order (decrement available stock)
 * @access  Internal (Orders module only)
 * 
 * @headers x-internal-key: string  // Internal API key for authentication
 * 
 * @body    {
 *            items: Array<{
 *              sku: string,
 *              quantity: number,
 *              orderId?: string  // For tracking
 *            }>,
 *            orderId: string,      // Reference to the order
 *            reservedBy: string    // Staff member or system process
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     reserved: boolean,
 *     items: Array<{
 *       sku: string,
 *       reserved: boolean,
 *       availableStock: number,
 *       message?: string
 *     }>,
 *     reservationId: string
 *   }
 * }
 * @response 409 {
 *   success: false,
 *   error: 'Insufficient stock',
 *   details: Array<{ sku: string, requested: number, available: number }>
 * }
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    // Internal API key validation (should match env variable)
    const internalKey = request.headers.get('x-internal-key');
    if (internalKey !== process.env.INTERNAL_API_KEY) {
      return errorResponse('Unauthorized - Invalid internal key', 401);
    }

    const body = await request.json();
    const { items, orderId, reservedBy } = body;

    if (!Array.isArray(items) || items.length === 0) {
      return errorResponse('Items array is required', 400);
    }

    if (!orderId) {
      return errorResponse('Order ID is required', 400);
    }

    // Validate all items first (check stock availability)
    const stockChecks = await Promise.all(
      items.map(async (item) => {
        const product = await Product.findOne({ 
          sku: item.sku.toUpperCase(),
          isActive: true 
        });
        
        if (!product) {
          return {
            sku: item.sku,
            found: false,
            available: 0,
            requested: item.quantity,
            sufficient: false
          };
        }

        return {
          sku: item.sku,
          found: true,
          available: product.stockQuantity,
          requested: item.quantity,
          sufficient: product.stockQuantity >= item.quantity
        };
      })
    );

    // Check if all items have sufficient stock
    const insufficientItems = stockChecks.filter(check => !check.sufficient);
    
    if (insufficientItems.length > 0) {
      return errorResponse('Insufficient stock', 409, {
        details: insufficientItems.map(item => ({
          sku: item.sku,
          requested: item.requested,
          available: item.available,
          reason: item.found ? 'Insufficient stock' : 'Product not found'
        }))
      });
    }

    // All items available - proceed with reservation
    const reservationResults = await Promise.all(
      items.map(async (item) => {
        const product = await Product.findOne({ 
          sku: item.sku.toUpperCase(),
          isActive: true 
        });

        if (!product) {
          return {
            sku: item.sku,
            reserved: false,
            availableStock: 0,
            message: 'Product not found'
          };
        }

        // Use the model method to reserve stock
        const success = await product.reserveStock(item.quantity);
        
        return {
          sku: item.sku,
          reserved: success,
          availableStock: product.stockQuantity,
          message: success ? 'Stock reserved' : 'Failed to reserve stock'
        };
      })
    );

    // Generate reservation ID for tracking
    const reservationId = `RES-${Date.now()}-${orderId.slice(-6)}`;

    // Log reservation for audit trail (implement based on your audit system)
    await logStockReservation({
      reservationId,
      orderId,
      items: reservationResults,
      reservedBy,
      timestamp: new Date(),
      type: 'RESERVE'
    });

    return successResponse({
      reserved: true,
      items: reservationResults,
      reservationId,
      orderId
    });

  } catch (error: any) {
    console.error('Error reserving stock:', error);
    return errorResponse(error.message || 'Failed to reserve stock', 500);
  }
}

// Helper: Log stock reservation (implement based on your audit system)
async function logStockReservation(data: any): Promise<void> {
  // Implementation depends on your audit logging infrastructure
  // Could be: AuditLog.create(data), send to logging service, etc.
  console.log('[STOCK RESERVATION]', {
    ...data,
    loggedAt: new Date().toISOString()
  });
}
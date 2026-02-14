// app/api/products/_internal/release/route.ts

/**
 * INTERNAL STOCK RELEASE API
 * 
 * POST /api/products/_internal/release
 * Internal API for releasing reserved stock when orders are cancelled
 * Not for direct client use - called by Orders module
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { Product } from '@/lib/models/PriceList';
import { successResponse, errorResponse } from '@/lib/utils/api-response';

/**
 * @route   POST /api/products/_internal/release
 * @desc    Release reserved stock back to inventory (order cancelled)
 * @access  Internal (Orders module only)
 * 
 * @headers x-internal-key: string  // Internal API key for authentication
 * 
 * @body    {
 *            items: Array<{
 *              sku: string,
 *              quantity: number
 *            }>,
 *            orderId: string,        // Reference to the cancelled order
 *            reservationId?: string, // Original reservation ID if available
 *            releasedBy: string,     // Staff member or system process
 *            reason: string          // Why stock is being released
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     released: boolean,
 *     items: Array<{
 *       sku: string,
 *       released: boolean,
 *       newStockLevel: number,
 *       message?: string
 *     }>,
 *     releaseId: string
 *   }
 * }
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    // Internal API key validation
    const internalKey = request.headers.get('x-internal-key');
    if (internalKey !== process.env.INTERNAL_API_KEY) {
      return errorResponse('Unauthorized - Invalid internal key', 401);
    }

    const body = await request.json();
    const { items, orderId, reservationId, releasedBy, reason } = body;

    if (!Array.isArray(items) || items.length === 0) {
      return errorResponse('Items array is required', 400);
    }

    if (!orderId) {
      return errorResponse('Order ID is required', 400);
    }

    if (!reason) {
      return errorResponse('Release reason is required', 400);
    }

    const releaseResults = await Promise.all(
      items.map(async (item) => {
        try {
          const product = await Product.findOne({ 
            sku: item.sku.toUpperCase(),
            isActive: true 
          });

          if (!product) {
            return {
              sku: item.sku,
              released: false,
              newStockLevel: null,
              message: 'Product not found or inactive'
            };
          }

          // Use the model method to release stock
          await product.releaseStock(item.quantity);
          
          return {
            sku: item.sku,
            released: true,
            quantityReleased: item.quantity,
            newStockLevel: product.stockQuantity,
            previousStockLevel: product.stockQuantity - item.quantity,
            message: 'Stock released successfully'
          };

        } catch (error: any) {
          return {
            sku: item.sku,
            released: false,
            newStockLevel: null,
            message: error.message || 'Failed to release stock'
          };
        }
      })
    );

    // Check if any releases failed
    const failedReleases = releaseResults.filter(r => !r.released);
    
    if (failedReleases.length > 0 && failedReleases.length === releaseResults.length) {
      // All failed
      return errorResponse('Failed to release all stock items', 500, {
        items: releaseResults
      });
    }

    // Generate release ID for tracking
    const releaseId = `REL-${Date.now()}-${orderId.slice(-6)}`;

    // Log release for audit trail
    await logStockRelease({
      releaseId,
      reservationId,
      orderId,
      items: releaseResults,
      releasedBy,
      reason,
      timestamp: new Date(),
      type: 'RELEASE',
      partialFailure: failedReleases.length > 0
    });

    return successResponse({
      released: true,
      items: releaseResults,
      releaseId,
      orderId,
      warning: failedReleases.length > 0 ? 'Some items failed to release' : undefined
    });

  } catch (error: any) {
    console.error('Error releasing stock:', error);
    return errorResponse(error.message || 'Failed to release stock', 500);
  }
}

// Helper: Log stock release
async function logStockRelease(data: any): Promise<void> {
  console.log('[STOCK RELEASE]', {
    ...data,
    loggedAt: new Date().toISOString()
  });
}
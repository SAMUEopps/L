// app/api/products/[id]/price/route.ts

/**
 * PRODUCT PRICE API
 * 
 * GET /api/products/:id/price?category=wholesale
 * Get price for specific client category
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Product } from '@/lib/models/PriceList';
import { successResponse, errorResponse } from '@/lib/utils/api-response';

/**
 * @route   GET /api/products/:id/price
 * @desc    Get price for specific client tier
 * @access  All authenticated staff (used by Orders module)
 * 
 * @query   category: 'retail' | 'wholesale' | 'special' (default: 'retail')
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     sku: string,
 *     name: string,
 *     unitPrice: number,
 *     category: string,
 *     available: boolean,
 *     stockQuantity: number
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
    const category = (searchParams.get('category') || 'retail') as 'retail' | 'wholesale' | 'special';

    // Validate category
    if (!['retail', 'wholesale', 'special'].includes(category)) {
      return errorResponse('Invalid category. Must be: retail, wholesale, or special', 400);
    }

    const product = await Product.findById(params.id);

    if (!product || !product.isActive) {
      return errorResponse('Product not found or inactive', 404);
    }

    return successResponse({
      sku: product.sku,
      name: product.name,
      unitPrice: product.pricing[category],
      category,
      available: product.stockQuantity > 0,
      stockQuantity: product.stockQuantity,
      canOrder: product.stockQuantity > 0 // Quick check for orders
    });

  } catch (error: any) {
    console.error('Error fetching price:', error);
    return errorResponse(error.message || 'Failed to fetch price', 500);
  }
}
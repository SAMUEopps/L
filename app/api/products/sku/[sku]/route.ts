// app/api/products/sku/[sku]/route.ts

/**
 * PRODUCT BY SKU API
 * 
 * GET /api/products/sku/:sku - Get product by SKU (for scanning)
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Product } from '@/lib/models/PriceList';
import { successResponse, errorResponse } from '@/lib/utils/api-response';

/**
 * @route   GET /api/products/sku/:sku
 * @desc    Get product by SKU (for barcode scanning)
 * @access  All authenticated staff
 * 
 * @response 200 {
 *   success: true,
 *   data: { product: IProduct }
 * }
 * 
 * @errors  404 - Product not found
 */
export async function GET(
  request: NextRequest,
  { params }: { params: { sku: string } }
) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    // Normalize SKU to uppercase
    const normalizedSku = params.sku.trim().toUpperCase();

    const product = await Product.findOne({ sku: normalizedSku, isActive: true })
      .populate('supplier', 'name');

    if (!product) {
      return errorResponse(`Product with SKU "${normalizedSku}" not found`, 404);
    }

    return successResponse({
      product,
      stockStatus: product.stockQuantity === 0 ? 'out-of-stock' :
        product.stockQuantity <= product.reorderLevel ? 'low-stock' : 'in-stock'
    });

  } catch (error: any) {
    console.error('Error fetching product by SKU:', error);
    return errorResponse(error.message || 'Failed to fetch product', 500);
  }
}
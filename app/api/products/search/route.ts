// app/api/products/search/route.ts

/**
 * PRODUCT SEARCH API
 * 
 * GET /api/products/search?q=paper&limit=10
 * Text search across name and description
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Product } from '@/lib/models/PriceList';
import { successResponse, errorResponse } from '@/lib/utils/api-response';

/**
 * @route   GET /api/products/search
 * @desc    Search products by name/description (for order entry)
 * @access  All authenticated staff
 * 
 * @query   {
 *            q: string (required, min 2 chars),
 *            category?: string,
 *            limit?: number (default: 20, max: 50)
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     query: string,
 *     results: IProduct[],
 *     count: number
 *   }
 * }
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { searchParams } = new URL(request.url);
    const query = searchParams.get('q');

    if (!query || query.length < 2) {
      return errorResponse('Search query must be at least 2 characters', 400);
    }

    const limit = Math.min(parseInt(searchParams.get('limit') || '20'), 50);
    const category = searchParams.get('category');

    // Build search query
    const searchQuery: any = {
      $text: { $search: query },
      isActive: true
    };

    if (category) {
      searchQuery.category = category;
    }

    const products = await Product.find(searchQuery, {
      score: { $meta: 'textScore' }
    })
      .sort({ score: { $meta: 'textScore' } })
      .limit(limit)
      .lean();

    // If no text search results, try regex fallback
    let results = products;
    if (products.length === 0) {
      const fallbackResults = await Product.find({
        $or: [
          { name: { $regex: query, $options: 'i' } },
          { sku: { $regex: query, $options: 'i' } }
        ],
        isActive: true
      }).limit(limit).lean();
      
      results = fallbackResults;
    }

    // Add computed fields
    const formattedResults = results.map((product: any) => ({
      ...product,
      stockStatus: product.stockQuantity === 0 ? 'out-of-stock' :
        product.stockQuantity <= product.reorderLevel ? 'low-stock' : 'in-stock'
    }));

    return successResponse({
      query,
      results: formattedResults,
      count: formattedResults.length,
      searchMethod: products.length > 0 ? 'text' : 'regex'
    });

  } catch (error: any) {
    console.error('Error searching products:', error);
    return errorResponse(error.message || 'Search failed', 500);
  }
}
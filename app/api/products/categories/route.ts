// app/api/products/categories/route.ts

/**
 * PRODUCT CATEGORIES API
 * 
 * GET /api/products/categories
 * List all product categories with counts
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Product } from '@/lib/models/PriceList';
import { successResponse, errorResponse } from '@/lib/utils/api-response';

/**
 * @route   GET /api/products/categories
 * @desc    Get all product categories with product counts
 * @access  All authenticated staff
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     categories: Array<{
 *       name: string,
 *       count: number,
 *       totalValue: number,
 *       lowStockCount: number
 *     }>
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

    const categories = await Product.aggregate([
      { $match: { isActive: true } },
      {
        $group: {
          _id: '$category',
          count: { $sum: 1 },
          totalValue: { $sum: { $multiply: ['$stockQuantity', '$costPrice'] } },
          lowStockCount: {
            $sum: {
              $cond: [
                { $and: [
                  { $lte: ['$stockQuantity', '$reorderLevel'] },
                  { $gt: ['$stockQuantity', 0] }
                ]},
                1, 0
              ]
            }
          }
        }
      },
      { $sort: { _id: 1 } }
    ]);

    return successResponse({
      categories: categories.map((cat: any) => ({
        name: cat._id,
        count: cat.count,
        totalValue: cat.totalValue,
        lowStockCount: cat.lowStockCount
      }))
    });

  } catch (error: any) {
    console.error('Error fetching categories:', error);
    return errorResponse(error.message || 'Failed to fetch categories', 500);
  }
}
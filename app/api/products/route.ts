// app/api/products/route.ts

/**
 * PRODUCTS API - Price List Module
 * 
 * GET  /api/products - List products with filtering
 * POST /api/products - Create new product
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Product } from '@/lib/models/PriceList';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

// ============================================================================
// GET /api/products - List products
// ============================================================================

/**
 * @route   GET /api/products
 * @desc    Get products list with filtering and search
 * @access  All authenticated staff
 * 
 * @query   {
 *            search?: string,           // Text search in name/description
 *            category?: string,         // Filter by category
 *            stockStatus?: 'in-stock' | 'low-stock' | 'out-of-stock',
 *            isActive?: 'true' | 'false',
 *            supplier?: string,         // ObjectId
 *            minPrice?: number,
 *            maxPrice?: number,
 *            page?: number (default: 1),
 *            limit?: number (default: 20),
 *            sortBy?: string (default: 'createdAt'),
 *            sortOrder?: 'asc' | 'desc' (default: 'desc')
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     products: IProduct[],
 *     pagination: {...},
 *     filters: { categories: string[] },
 *     summary: {
 *       totalValue: number,
 *       lowStockCount: number,
 *       outOfStockCount: number
 *     }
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
    
    // Build query
    const query: any = {};

    // Text search
    if (searchParams.get('search')) {
      query.$text = { $search: searchParams.get('search')! };
    }

    // Category filter
    if (searchParams.get('category')) {
      query.category = searchParams.get('category');
    }

    // Stock status filter
    if (searchParams.get('stockStatus')) {
      const status = searchParams.get('stockStatus');
      switch (status) {
        case 'out-of-stock':
          query.stockQuantity = 0;
          break;
        case 'low-stock':
          query.$expr = { $lte: ['$stockQuantity', '$reorderLevel'] };
          query.stockQuantity = { $gt: 0 };
          break;
        case 'in-stock':
          query.$expr = { $gt: ['$stockQuantity', '$reorderLevel'] };
          break;
      }
    }

    // Active status
    if (searchParams.get('isActive')) {
      query.isActive = searchParams.get('isActive') === 'true';
    } else {
      query.isActive = true; // Default to active only
    }

    // Supplier filter
    if (searchParams.get('supplier')) {
      query.supplier = new Types.ObjectId(searchParams.get('supplier')!);
    }

    // Price range
    const priceQuery: any = {};
    if (searchParams.get('minPrice')) {
      priceQuery.$gte = parseFloat(searchParams.get('minPrice')!);
    }
    if (searchParams.get('maxPrice')) {
      priceQuery.$lte = parseFloat(searchParams.get('maxPrice')!);
    }
    if (Object.keys(priceQuery).length > 0) {
      query['pricing.retail'] = priceQuery;
    }

    // Pagination
    const page = parseInt(searchParams.get('page') || '1');
    const limit = Math.min(parseInt(searchParams.get('limit') || '20'), 100);
    const skip = (page - 1) * limit;

    // Sorting
    const sortBy = searchParams.get('sortBy') || 'createdAt';
    const sortOrder = searchParams.get('sortOrder') === 'asc' ? 1 : -1;
    const sort: any = {};
    sort[sortBy] = sortOrder;

    // Execute query
    const [products, total, categories] = await Promise.all([
      Product.find(query)
        .populate('supplier', 'name contactPerson')
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .lean(),
      Product.countDocuments(query),
      Product.distinct('category', { isActive: true })
    ]);

    // Calculate summary stats
    const summary = await Product.aggregate([
      { $match: { isActive: true } },
      {
        $group: {
          _id: null,
          totalValue: { 
            $sum: { $multiply: ['$stockQuantity', '$costPrice'] } 
          },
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
          },
          outOfStockCount: {
            $sum: {
              $cond: [{ $eq: ['$stockQuantity', 0] }, 1, 0]
            }
          }
        }
      }
    ]);

    // Add computed fields
    const formattedProducts = products.map((product: any) => ({
      ...product,
      stockStatus: getStockStatus(product.stockQuantity, product.reorderLevel),
      isLowStock: product.stockQuantity <= product.reorderLevel && product.stockQuantity > 0,
      retailMargin: product.costPrice > 0 
        ? ((product.pricing.retail - product.costPrice) / product.costPrice * 100).toFixed(1)
        : 0
    }));

    return successResponse({
      products: formattedProducts,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      },
      filters: {
        categories: categories.sort()
      },
      summary: {
        totalValue: summary[0]?.totalValue || 0,
        lowStockCount: summary[0]?.lowStockCount || 0,
        outOfStockCount: summary[0]?.outOfStockCount || 0
      }
    });

  } catch (error: any) {
    console.error('Error fetching products:', error);
    return errorResponse(error.message || 'Failed to fetch products', 500);
  }
}

// ============================================================================
// POST /api/products - Create new product
// ============================================================================

/**
 * @route   POST /api/products
 * @desc    Create new product in price list
 * @access  Operations (Gilbert), Admin
 * 
 * @body    {
 *            sku: string,
 *            name: string,
 *            description?: string,
 *            category: string,
 *            photos?: string[],
 *            pricing: {
 *              retail: number,
 *              wholesale: number,
 *              special: number
 *            },
 *            costPrice: number,
 *            supplier?: string (ObjectId),
 *            stockQuantity?: number (default: 0),
 *            reorderLevel?: number (default: 10)
 *          }
 * 
 * @response 201 {
 *   success: true,
 *   data: { product: IProduct }
 * }
 * 
 * @errors  400 - Validation error
 *         409 - Duplicate SKU
 *         403 - Insufficient permissions
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    // Authorization: Only operations and admin can create products
    if (!['operations', 'admin', 'manager'].includes(session.user.role)) {
      return errorResponse('Only operations staff can create products', 403);
    }

    const body = await request.json();

    // Validate required fields
    const requiredFields = ['sku', 'name', 'category', 'pricing', 'costPrice'];
    for (const field of requiredFields) {
      if (!body[field]) {
        return errorResponse(`${field} is required`, 400);
      }
    }

    // Validate pricing tiers
    const tiers = ['retail', 'wholesale', 'special'];
    for (const tier of tiers) {
      if (body.pricing[tier] === undefined || body.pricing[tier] < 0) {
        return errorResponse(`pricing.${tier} must be a positive number`, 400);
      }
      // Business rule: Selling price must be >= cost price
      if (body.pricing[tier] < body.costPrice) {
        return errorResponse(
          `pricing.${tier} (${body.pricing[tier]}) cannot be below costPrice (${body.costPrice})`,
          400
        );
      }
    }

    // Normalize SKU to uppercase
    const normalizedSku = body.sku.trim().toUpperCase();

    // Check for duplicate SKU
    const existing = await Product.findOne({ sku: normalizedSku });
    if (existing) {
      return errorResponse(
        `SKU "${normalizedSku}" already exists`,
        409,
        { existingProductId: existing._id }
      );
    }

    // Create product
    const product = new Product({
      sku: normalizedSku,
      name: body.name.trim(),
      description: body.description?.trim(),
      category: body.category.trim(),
      photos: body.photos || [],
      pricing: {
        retail: body.pricing.retail,
        wholesale: body.pricing.wholesale,
        special: body.pricing.special
      },
      costPrice: body.costPrice,
      supplier: body.supplier ? new Types.ObjectId(body.supplier) : undefined,
      stockQuantity: body.stockQuantity || 0,
      reorderLevel: body.reorderLevel || 10,
      priceHistory: [], // Empty for new product
      isActive: true
    });

    await product.save();

    // Log activity
    console.log(`[Activity] PRODUCT_CREATED: ${normalizedSku} by ${session.user.id}`);

    // Check if low stock alert needed
    if (product.stockQuantity <= product.reorderLevel) {
      // Trigger dashboard alert
      try {
        await fetch(`${process.env.NEXT_PUBLIC_API_URL}/api/dashboard/alert`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: 'LOW_STOCK',
            productId: product._id,
            sku: product.sku,
            currentStock: product.stockQuantity,
            reorderLevel: product.reorderLevel
          })
        });
      } catch (err) {
        console.log('Dashboard alert failed (non-critical):', err);
      }
    }

    const populatedProduct = await Product.findById(product._id)
      .populate('supplier', 'name');

    return successResponse({
      product: populatedProduct,
      stockStatus: getStockStatus(product.stockQuantity, product.reorderLevel),
      message: `Product ${normalizedSku} created successfully`
    }, 201);

  } catch (error: any) {
    console.error('Error creating product:', error);
    return errorResponse(error.message || 'Failed to create product', 500);
  }
}

// Helper function
function getStockStatus(quantity: number, reorderLevel: number): string {
  if (quantity === 0) return 'out-of-stock';
  if (quantity <= reorderLevel) return 'low-stock';
  return 'in-stock';
}
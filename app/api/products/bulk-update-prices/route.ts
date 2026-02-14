// app/api/products/bulk-update-prices/route.ts

/**
 * BULK PRICE UPDATE API
 * 
 * POST /api/products/bulk-update-prices
 * Update prices for multiple products by category
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Product } from '@/lib/models/PriceList';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   POST /api/products/bulk-update-prices
 * @desc    Bulk update prices for products in a category
 * @access  Operations (Gilbert), Admin
 * 
 * @body    {
 *            category: string,           // Required: which category to update
 *            increasePercent: number,    // Percentage increase (e.g., 5 for 5%)
 *            tiers?: string[],           // Which tiers to update ['retail', 'wholesale']
 *            reason: string,             // Required: business justification
 *            effectiveDate?: string      // When change takes effect (default: now)
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     updated: number,
 *     category: string,
 *     averageIncrease: number,
 *     priceChanges: Array<{
 *       sku: string,
 *       tier: string,
 *       oldPrice: number,
 *       newPrice: number
 *     }>
 *   }
 * }
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    if (!['operations', 'admin', 'manager'].includes(session.user.role)) {
      return errorResponse('Insufficient permissions. Only Operations, Admin, or Manager can perform bulk price updates', 403);
    }

    const body = await request.json();
    const { 
      category, 
      increasePercent, 
      tiers = ['retail', 'wholesale'], 
      reason, 
      effectiveDate = new Date().toISOString() 
    } = body;

    // Validation
    if (!category) {
      return errorResponse('Category is required', 400);
    }

    if (!increasePercent || increasePercent < -50 || increasePercent > 100) {
      return errorResponse('Increase percent must be between -50 and 100', 400);
    }

    if (!reason || reason.length < 10) {
      return errorResponse('Reason is required and must be at least 10 characters', 400);
    }

    // Find all products in category
    const products = await Product.find({ 
      category: category,
      isActive: true 
    });

    if (products.length === 0) {
      return errorResponse(`No active products found in category: ${category}`, 404);
    }

    const priceChanges: any[] = [];
    let updatedCount = 0;
    let totalIncreasePercent = 0;

    // Process each product
    for (const product of products) {
      const updateData: any = {
        lastPriceUpdate: new Date(effectiveDate),
        priceUpdateReason: reason,
        updatedBy: session.user.id,
        updatedAt: new Date()
      };

      // Update retail price if requested
      if (tiers.includes('retail') && product.retailPrice) {
        const oldPrice = product.retailPrice;
        const newPrice = Math.round(oldPrice * (1 + increasePercent / 100) * 100) / 100;
        
        updateData.retailPrice = newPrice;
        priceChanges.push({
          sku: product.sku,
          tier: 'retail',
          oldPrice,
          newPrice,
          productName: product.name
        });
        
        totalIncreasePercent += ((newPrice - oldPrice) / oldPrice) * 100;
      }

      // Update wholesale price if requested
      if (tiers.includes('wholesale') && product.wholesalePrice) {
        const oldPrice = product.wholesalePrice;
        const newPrice = Math.round(oldPrice * (1 + increasePercent / 100) * 100) / 100;
        
        updateData.wholesalePrice = newPrice;
        priceChanges.push({
          sku: product.sku,
          tier: 'wholesale',
          oldPrice,
          newPrice,
          productName: product.name
        });
        
        totalIncreasePercent += ((newPrice - oldPrice) / oldPrice) * 100;
      }

      // Apply updates
      await Product.updateOne(
        { _id: product._id },
        { $set: updateData }
      );

      updatedCount++;
    }

    // Create audit log entry
    await createPriceUpdateAudit({
      category,
      increasePercent,
      tiers,
      reason,
      effectiveDate,
      updatedBy: session.user.id,
      updatedByName: session.user.name,
      productsAffected: updatedCount,
      priceChanges
    });

    const averageIncrease = priceChanges.length > 0 
      ? totalIncreasePercent / priceChanges.length 
      : 0;

    return successResponse({
      updated: updatedCount,
      category,
      averageIncrease: Math.round(averageIncrease * 100) / 100,
      effectiveDate,
      priceChanges
    });

  } catch (error: any) {
    console.error('Error in bulk price update:', error);
    return errorResponse(error.message || 'Failed to update prices', 500);
  }
}

// Helper function to create audit log
async function createPriceUpdateAudit(data: any) {
  // Implementation depends on your audit logging system
  // This could be a separate AuditLog model or external service
  console.log('Price update audit:', {
    ...data,
    timestamp: new Date(),
    type: 'BULK_PRICE_UPDATE'
  });
}
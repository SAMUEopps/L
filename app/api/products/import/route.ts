// app/api/products/import/route.ts

/**
 * PRODUCT CSV IMPORT API
 * 
 * POST /api/products/import
 * Bulk import products from CSV file
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Product } from '@/lib/models/PriceList';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   POST /api/products/import
 * @desc    Bulk import products from CSV/JSON data
 * @access  Admin, Operations, Manager
 * 
 * @body    {
 *            products: Array<{
 *              sku: string,
 *              name: string,
 *              category: string,
 *              pricing: { retail: number, wholesale: number, special: number },
 *              costPrice?: number,
 *              stockQuantity?: number,
 *              reorderLevel?: number,
 *              description?: string,
 *              photos?: string[]
 *            }>,
 *            options?: {
 *              skipDuplicates?: boolean,  // Skip if SKU exists (default: true)
 *              updateExisting?: boolean,  // Update if SKU exists (default: false)
 *              validateOnly?: boolean     // Only validate, don't save (default: false)
 *            }
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     imported: number,
 *     updated: number,
 *     skipped: number,
 *     failed: number,
 *     errors: Array<{ row: number, sku: string, error: string }>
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

    // Check permissions
    if (!['admin', 'operations', 'manager'].includes(session.user.role)) {
      return errorResponse('Insufficient permissions', 403);
    }

    const body = await request.json();
    const { products, options = {} } = body;
    
    const {
      skipDuplicates = true,
      updateExisting = false,
      validateOnly = false
    } = options;

    if (!Array.isArray(products) || products.length === 0) {
      return errorResponse('Products array is required', 400);
    }

    // Limit batch size
    if (products.length > 1000) {
      return errorResponse('Maximum 1000 products per import batch', 400);
    }

    const results = {
      imported: 0,
      updated: 0,
      skipped: 0,
      failed: 0,
      errors: [] as Array<{ row: number; sku: string; error: string }>
    };

    // Process each product
    for (let i = 0; i < products.length; i++) {
      const productData = products[i];
      const rowNum = i + 1;

      try {
        // Validation
        const validationError = validateProductData(productData);
        if (validationError) {
          results.failed++;
          results.errors.push({ row: rowNum, sku: productData.sku || 'N/A', error: validationError });
          continue;
        }

        // Normalize SKU to uppercase
        const sku = productData.sku.toUpperCase().trim();

        // Check for existing product
        const existingProduct = await Product.findOne({ sku });

        if (existingProduct) {
          if (validateOnly) {
            results.skipped++;
            continue;
          }

          if (updateExisting) {
            // Update existing product
            const updateData = buildUpdateData(productData, session.user.id);
            
            // Track price changes if pricing modified
            if (updateData.pricing) {
              trackPriceChanges(existingProduct, updateData.pricing, session.user.id, 'Bulk import update');
            }

            await Product.updateOne({ _id: existingProduct._id }, { $set: updateData });
            results.updated++;
          } else if (skipDuplicates) {
            results.skipped++;
          } else {
            results.failed++;
            results.errors.push({ row: rowNum, sku, error: 'SKU already exists' });
          }
          continue;
        }

        if (validateOnly) {
          results.imported++; // Would be imported
          continue;
        }

        // Create new product
        const newProduct = new Product({
          sku,
          name: productData.name.trim(),
          description: productData.description?.trim(),
          category: productData.category.trim(),
          pricing: {
            retail: Number(productData.pricing.retail) || 0,
            wholesale: Number(productData.pricing.wholesale) || 0,
            special: Number(productData.pricing.special) || 0
          },
          costPrice: Number(productData.costPrice) || 0,
          stockQuantity: Number(productData.stockQuantity) || 0,
          reorderLevel: Number(productData.reorderLevel) || 10,
          photos: productData.photos || [],
          isActive: true,
          priceHistory: [] // No history for new products
        });

        await newProduct.save();
        results.imported++;

      } catch (error: any) {
        results.failed++;
        results.errors.push({ 
          row: rowNum, 
          sku: productData.sku || 'N/A', 
          error: error.message || 'Unknown error' 
        });
      }
    }

    // If validation only mode, reset counters to show what would happen
    if (validateOnly) {
      return successResponse({
        ...results,
        mode: 'validation',
        message: 'Validation complete. No changes were saved.'
      });
    }

    return successResponse({
      ...results,
      message: `Import complete: ${results.imported} imported, ${results.updated} updated, ${results.skipped} skipped, ${results.failed} failed`
    });

  } catch (error: any) {
    console.error('Error in product import:', error);
    return errorResponse(error.message || 'Failed to import products', 500);
  }
}

// Helper: Validate product data structure
function validateProductData(data: any): string | null {
  if (!data.sku || typeof data.sku !== 'string') {
    return 'SKU is required and must be a string';
  }

  if (!data.name || typeof data.name !== 'string' || data.name.trim().length < 2) {
    return 'Name is required and must be at least 2 characters';
  }

  if (!data.category || typeof data.category !== 'string') {
    return 'Category is required';
  }

  if (!data.pricing || typeof data.pricing !== 'object') {
    return 'Pricing object is required';
  }

  const tiers = ['retail', 'wholesale', 'special'];
  for (const tier of tiers) {
    const price = data.pricing[tier];
    if (price === undefined || price === null) {
      return `Pricing.${tier} is required`;
    }
    if (isNaN(Number(price)) || Number(price) < 0) {
      return `Pricing.${tier} must be a non-negative number`;
    }
  }

  // Validate SKU format (alphanumeric and hyphens only)
  if (!/^[A-Z0-9-]+$/i.test(data.sku)) {
    return 'SKU must contain only letters, numbers, and hyphens';
  }

  return null;
}

// Helper: Build update data from import
function buildUpdateData(data: any, userId: string): any {
  const updateData: any = {
    updatedAt: new Date()
  };

  if (data.name) updateData.name = data.name.trim();
  if (data.category) updateData.category = data.category.trim();
  if (data.description) updateData.description = data.description.trim();
  
  if (data.pricing) {
    updateData.pricing = {
      retail: Number(data.pricing.retail),
      wholesale: Number(data.pricing.wholesale),
      special: Number(data.pricing.special)
    };
  }
  
  if (data.costPrice !== undefined) updateData.costPrice = Number(data.costPrice);
  if (data.stockQuantity !== undefined) updateData.stockQuantity = Number(data.stockQuantity);
  if (data.reorderLevel !== undefined) updateData.reorderLevel = Number(data.reorderLevel);
  if (data.photos) updateData.photos = data.photos;
  if (data.isActive !== undefined) updateData.isActive = Boolean(data.isActive);

  return updateData;
}

// Helper: Track price changes in history
function trackPriceChanges(existingProduct: any, newPricing: any, userId: string, reason: string): void {
  const tiers: ('retail' | 'wholesale' | 'special')[] = ['retail', 'wholesale', 'special'];
  
  for (const tier of tiers) {
    const oldPrice = existingProduct.pricing[tier];
    const newPrice = newPricing[tier];
    
    if (oldPrice !== newPrice) {
      existingProduct.priceHistory.push({
        oldPrice,
        newPrice,
        tier,
        changedBy: new Types.ObjectId(userId),
        changedAt: new Date(),
        reason
      });
    }
  }
}
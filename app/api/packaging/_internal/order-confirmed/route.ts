// app/api/packaging/_internal/order-confirmed/route.ts

/**
 * INTERNAL: Order Confirmed Handler
 * 
 * POST /api/packaging/_internal/order-confirmed
 * Called by Orders module when order is confirmed
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { PackagingTask } from '@/lib/models/PackagingFlow';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   POST /api/packaging/_internal/order-confirmed
 * @desc    Auto-create packaging task from confirmed order
 * @access  Internal API only
 * 
 * @headers X-Internal-API-Key
 * 
 * @body    {
 *            orderId: string,
 *            documentId: string,
 *            priority?: string,
 *            deadline?: string,
 *            createdBy: string
 *          }
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    // Verify internal API key
    const apiKey = request.headers.get('X-Internal-API-Key');
    if (apiKey !== process.env.INTERNAL_API_KEY) {
      return errorResponse('Unauthorized', 401);
    }

    const body = await request.json();

    // Call the main create endpoint logic
    const response = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/api/packaging/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-API-Key': process.env.INTERNAL_API_KEY || ''
      },
      body: JSON.stringify({
        order: body.orderId,
        document: body.documentId,
        priority: body.priority,
        deadline: body.deadline,
        createdBy: body.createdBy
      })
    });

    const result = await response.json();

    if (!response.ok) {
      return errorResponse(result.message || 'Failed to create task', response.status);
    }

    return successResponse({
      message: 'Packaging task auto-created from order confirmation',
      task: result.data
    });

  } catch (error: any) {
    console.error('Error in internal order-confirmed handler:', error);
    return errorResponse(error.message || 'Internal handler failed', 500);
  }
}
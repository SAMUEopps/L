// app/api/auth/me/history/route.ts

/**
 * GET /api/auth/me/history
 * 
 * Get login history for current user.
 * 
 * @headers Authorization: Bearer <token>
 * 
 * @query {
 *   page?: number,
 *   limit?: number,
 *   days?: number (default: 30)
 * }
 * 
 * @response 200 {
 *   success: true,
 *   data: SecurityLog[],
 *   meta: { page, limit, total }
 * }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { authenticateRequest } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';

export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    const { searchParams } = new URL(request.url);
    const page = parseInt(searchParams.get('page') || '1');
    const limit = Math.min(parseInt(searchParams.get('limit') || '20'), 100);
    const days = parseInt(searchParams.get('days') || '30');

    const { SecurityLog } = await import('@/lib/models/SecurityLog');

    const skip = (page - 1) * limit;
    const startDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const [logs, total] = await Promise.all([
      SecurityLog.find({
        user: auth.userId,
        createdAt: { $gte: startDate }
      })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      SecurityLog.countDocuments({
        user: auth.userId,
        createdAt: { $gte: startDate }
      })
    ]);

    return successResponse(logs, undefined, {
      page,
      limit,
      total,
      days
    });

  } catch (error) {
    console.error('Get history error:', error);
    return errors.serverError();
  }
}
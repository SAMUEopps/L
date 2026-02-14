// app/api/auth/security-log/route.ts

/**
 * GET /api/auth/security-log
 * 
 * Get security logs with filtering.
 * 
 * @access Admin (all logs), Self (own logs only)
 * 
 * @query {
 *   userId?: string,
 *   action?: string,
 *   severity?: 'INFO' | 'WARNING' | 'CRITICAL',
 *   startDate?: string,
 *   endDate?: string,
 *   page?: number,
 *   limit?: number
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
import { SecurityLog } from '@/lib/models/SecurityLog';
import { authenticateRequest, hasPermission } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';

export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    const { searchParams } = new URL(request.url);
    const userId = searchParams.get('userId');
    const action = searchParams.get('action');
    const severity = searchParams.get('severity');
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');
    const page = parseInt(searchParams.get('page') || '1');
    const limit = parseInt(searchParams.get('limit') || '50');

    // Build query
    const query: any = {};

    // Permission check - non-admins can only see own logs
    if (!hasPermission(auth, 'SECURITY_LOG', 'READ')) {
      query.user = auth.userId;
    } else if (userId) {
      query.user = userId;
    }

    if (action) query.action = action;
    if (severity) query.severity = severity;
    
    if (startDate || endDate) {
      query.createdAt = {};
      if (startDate) query.createdAt.$gte = new Date(startDate);
      if (endDate) query.createdAt.$lte = new Date(endDate);
    }

    const skip = (page - 1) * limit;

    const [logs, total] = await Promise.all([
      SecurityLog.find(query)
        .populate('user', 'email staff.firstName staff.lastName')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      SecurityLog.countDocuments(query)
    ]);

    return successResponse(logs, undefined, {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit)
    });

  } catch (error) {
    console.error('Security log error:', error);
    return errors.serverError();
  }
}
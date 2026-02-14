// app/api/auth/invites/route.ts

/**
 * GET /api/auth/invites
 * 
 * List all invitations with filtering and pagination.
 * 
 * @access Admin, Manager
 * 
 * @query {
 *   status?: 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'REVOKED'
 *   page?: number (default: 1)
 *   limit?: number (default: 20, max: 100)
 *   sortBy?: string (default: 'createdAt')
 *   sortOrder?: 'asc' | 'desc' (default: 'desc')
 * }
 * 
 * @response 200 {
 *   success: true,
 *   data: Invitation[],
 *   meta: { page, limit, total, pages }
 * }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { Invitation } from '@/lib/models';
import { authenticateRequest, hasPermission } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';

export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    if (!hasPermission(auth, 'STAFF', 'READ')) {
      return errors.forbidden();
    }

    const { searchParams } = new URL(request.url);
    
    // Parse query parameters
    const status = searchParams.get('status');
    const page = parseInt(searchParams.get('page') || '1');
    const limit = Math.min(parseInt(searchParams.get('limit') || '20'), 100);
    const sortBy = searchParams.get('sortBy') || 'createdAt';
    const sortOrder = searchParams.get('sortOrder') || 'desc';

    // Build query
    const query: any = {};
    if (status) query.status = status;

    // Execute query with pagination
    const skip = (page - 1) * limit;
    
    const [invitations, total] = await Promise.all([
      Invitation.find(query)
        .populate('invitedBy', 'firstName lastName email')
        .populate('staff', 'firstName lastName role department')
        .populate('resentBy', 'firstName lastName')
        .populate('revokedBy', 'firstName lastName')
        .sort({ [sortBy]: sortOrder === 'desc' ? -1 : 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Invitation.countDocuments(query)
    ]);

    // Sanitize tokens (only show first 8 chars)
    const sanitizedInvitations = invitations.map((inv: any) => ({
      ...inv,
      token: inv.token ? `${inv.token.substring(0, 8)}...` : undefined
    }));

    return successResponse(sanitizedInvitations, undefined, {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit)
    });

  } catch (error) {
    console.error('List invitations error:', error);
    return errors.serverError();
  }
}
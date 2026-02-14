// app/api/auth/users/[id]/suspend/route.ts

/**
 * POST /api/auth/users/:id/suspend
 * 
 * Suspend user account.
 * 
 * @access Admin, Manager
 * 
 * @body {
 *   reason: string,
 *   duration?: number // hours, undefined = indefinite
 * }
 * 
 * @response 200 { success: true, message: 'User suspended' }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { User } from '@/lib/models/index';
import { authenticateRequest, hasPermission } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';
import { SecurityLog } from '@/lib/models/SecurityLog';

interface Params {
  params: { id: string };
}

export async function POST(request: NextRequest, { params }: Params) {
  try {
    await dbConnect();

    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    if (!hasPermission(auth, 'USERS', 'UPDATE')) {
      return errors.forbidden();
    }

    const { id } = params;
    const { reason, duration } = await request.json();

    if (!reason) {
      return errors.validationError('Suspension reason required');
    }

    if (id === auth.userId) {
      return errors.forbidden('Cannot suspend yourself');
    }

    const user = await User.findById(id);
    if (!user) {
      return errors.notFound('User');
    }

    user.status = 'SUSPENDED';
    user.suspension = {
      reason,
      suspendedBy: auth.userId,
      suspendedAt: new Date(),
      expiresAt: duration ? new Date(Date.now() + duration * 60 * 60 * 1000) : undefined
    };

    // Terminate all sessions
    user.sessions = user.sessions.map((session: any) => ({
      ...session.toObject(),
      isActive: false,
      endedAt: new Date()
    }));

    await user.save();

    await SecurityLog.create({
      user: auth.userId,
      action: 'USER_SUSPENDED',
      severity: 'CRITICAL',
      details: {
        targetUser: id,
        reason,
        duration,
        ipAddress: request.ip
      }
    });

    return successResponse(null, 'User suspended successfully');

  } catch (error) {
    console.error('Suspend user error:', error);
    return errors.serverError();
  }
}
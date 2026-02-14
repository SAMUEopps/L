// app/api/auth/users/[id]/unlock/route.ts

/**
 * POST /api/auth/users/:id/unlock
 * 
 * Unlock suspended/locked account.
 * 
 * @access Admin, Manager
 * 
 * @body { reason?: string }
 * 
 * @response 200 { success: true, message: 'User unlocked' }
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
    const { reason } = await request.json();

    const user = await User.findById(id);
    if (!user) {
      return errors.notFound('User');
    }

    if (user.status === 'ACTIVE') {
      return errors.conflict('User is already active');
    }

    const previousStatus = user.status;
    user.status = 'ACTIVE';
    user.suspension = undefined;
    user.security.failedLoginAttempts = 0;
    user.security.lockedAt = undefined;
    user.security.pinDisabledUntil = undefined;

    await user.save();

    await SecurityLog.create({
      user: auth.userId,
      action: 'USER_UNLOCKED',
      severity: 'WARNING',
      details: {
        targetUser: id,
        previousStatus,
        reason,
        ipAddress: request.ip
      }
    });

    return successResponse(null, 'User account unlocked');

  } catch (error) {
    console.error('Unlock user error:', error);
    return errors.serverError();
  }
}
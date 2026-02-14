// app/api/auth/users/[id]/route.ts

/**
 * GET /api/auth/users/:id
 * 
 * Get detailed user information.
 * 
 * @access Admin, Manager (own staff only), Self
 * 
 * @response 200 {
 *   success: true,
 *   data: User
 * }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { User } from '@/lib/models/index';
import { authenticateRequest, hasPermission } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';

interface Params {
  params: { id: string };
}

export async function GET(request: NextRequest, { params }: Params) {
  try {
    await dbConnect();

    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    const { id } = params;

    // Check permissions
    const isSelf = id === auth.userId;
    const canReadAny = hasPermission(auth, 'STAFF', 'READ');
    
    if (!isSelf && !canReadAny) {
      return errors.forbidden();
    }

    const user = await User.findById(id)
      .populate('staff', '-__v')
      .select('-passwordHash -pinHash -twoFactorSecret -passwordResetToken');

    if (!user) {
      return errors.notFound('User');
    }

    // Managers can only view users with lower role levels
    if (auth.role === 'MANAGER' && user.roleLevel >= auth.roleLevel && !isSelf) {
      return errors.forbidden();
    }

    return successResponse(user);

  } catch (error) {
    console.error('Get user error:', error);
    return errors.serverError();
  }
}
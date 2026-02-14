// app/api/auth/me/route.ts

/**
 * GET /api/auth/me
 * 
 * Get current authenticated user details.
 * 
 * @headers Authorization: Bearer <token>
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     id: string,
 *     email: string,
 *     role: string,
 *     roleLevel: number,
 *     permissions: [],
 *     staff: { ... },
 *     status: string,
 *     lastLoginAt: Date,
 *     twoFactorEnabled: boolean,
 *     createdAt: Date
 *   }
 * }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { User } from '@/lib/models';
import { authenticateRequest } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';

export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    const user = await User.findById(auth.userId)
      .populate('staff', '-__v')
      .select('-passwordHash -pinHash -twoFactorSecret -sessions');

    if (!user) {
      return errors.notFound('User');
    }

    return successResponse({
      id: user._id,
      email: user.email,
      role: user.role,
      roleLevel: user.roleLevel,
      permissions: user.permissions,
      staff: user.staff,
      status: user.status,
      lastLoginAt: user.lastLoginAt,
      twoFactorEnabled: user.twoFactorEnabled,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt
    });

  } catch (error) {
    console.error('Get me error:', error);
    return errors.serverError();
  }
}

/**
 * PATCH /api/auth/me
 * 
 * Update current user profile.
 * 
 * @body {
 *   firstName?: string,
 *   lastName?: string,
 *   phone?: string,
 *   avatar?: string
 * }
 * 
 * @response 200 { success: true, data: updatedUser }
 */
export async function PATCH(request: NextRequest) {
  try {
    await dbConnect();

    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    const body = await request.json();
    const allowedUpdates = ['firstName', 'lastName', 'phone', 'avatar'];
    
    const updates: any = {};
    allowedUpdates.forEach(field => {
      if (body[field] !== undefined) updates[field] = body[field];
    });

    // Update staff record instead of user directly
    const { Staff } = await import('@/lib/models/Staff');
    const user = await User.findById(auth.userId);
    
    if (!user) {
      return errors.notFound('User');
    }

    await Staff.findByIdAndUpdate(user.staff, updates, { new: true });

    // Log security event
    const { SecurityLog } = await import('@/lib/models/SecurityLog');
    await SecurityLog.create({
      user: user._id,
      action: 'PROFILE_UPDATED',
      severity: 'INFO',
      details: { updates: Object.keys(updates) }
    });

    return successResponse(null, 'Profile updated successfully');

  } catch (error) {
    console.error('Update profile error:', error);
    return errors.serverError();
  }
}
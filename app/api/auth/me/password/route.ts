// app/api/auth/me/password/route.ts

/**
 * PUT /api/auth/me/password
 * 
 * Change current user password.
 * 
 * @headers Authorization: Bearer <token>
 * 
 * @body {
 *   currentPassword: string,
 *   newPassword: string,
 *   confirmPassword: string
 * }
 * 
 * @response 200 { success: true, message: 'Password updated successfully' }
 * @response 400 { success: false, error: 'Current password is incorrect' }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { User } from '@/lib/models';
import { authenticateRequest } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';
import { comparePassword, hashPassword, validatePasswordStrength } from '@/lib/utils/password';

export async function PUT(request: NextRequest) {
  try {
    await dbConnect();

    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    const body = await request.json();
    const { currentPassword, newPassword, confirmPassword } = body;

    if (!currentPassword || !newPassword || !confirmPassword) {
      return errors.validationError('All password fields are required');
    }

    if (newPassword !== confirmPassword) {
      return errors.validationError('New passwords do not match');
    }

    const passwordCheck = validatePasswordStrength(newPassword);
    if (!passwordCheck.valid) {
      return errors.validationError(passwordCheck.message!);
    }

    const user = await User.findById(auth.userId);
    if (!user) {
      return errors.notFound('User');
    }

    // Verify current password
    const isValid = await comparePassword(currentPassword, user.passwordHash);
    if (!isValid) {
      return errors.unauthorized('Current password is incorrect');
    }

    // Hash and update new password
    user.passwordHash = await hashPassword(newPassword);
    user.passwordChangedAt = new Date();
    await user.save();

    // Log security event
    const { SecurityLog } = await import('@/lib/models/SecurityLog');
    await SecurityLog.create({
      user: user._id,
      action: 'PASSWORD_CHANGED',
      severity: 'INFO',
      details: {
        ipAddress: request.ip || 'unknown'
      }
    });

    return successResponse(null, 'Password updated successfully');

  } catch (error) {
    console.error('Change password error:', error);
    return errors.serverError();
  }
}
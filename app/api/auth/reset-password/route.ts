// app/api/auth/reset-password/route.ts

/**
 * POST /api/auth/reset-password
 * 
 * Reset password using token from email.
 * 
 * @body {
 *   token: string,
 *   newPassword: string,
 *   confirmPassword: string
 * }
 * 
 * @response 200 { success: true, message: 'Password reset successful' }
 * @response 400 { success: false, error: 'Invalid or expired token' }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { User } from '@/lib/models';
import { successResponse, errors } from '@/lib/utils/api-response';
import { hashPassword, validatePasswordStrength } from '@/lib/utils/password';

export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const body = await request.json();
    const { token, newPassword, confirmPassword } = body;

    if (!token || !newPassword || !confirmPassword) {
      return errors.validationError('All fields are required');
    }

    if (newPassword !== confirmPassword) {
      return errors.validationError('Passwords do not match');
    }

    const passwordCheck = validatePasswordStrength(newPassword);
    if (!passwordCheck.valid) {
      return errors.validationError(passwordCheck.message!);
    }

    const user = await User.findOne({
      passwordResetToken: token,
      passwordResetExpires: { $gt: new Date() }
    });

    if (!user) {
      return errors.unauthorized('Invalid or expired reset token');
    }

    // Update password
    user.passwordHash = await hashPassword(newPassword);
    user.passwordResetToken = undefined;
    user.passwordResetExpires = undefined;
    user.passwordChangedAt = new Date();
    await user.save();

    // Invalidate all sessions
    user.sessions.forEach((session: any) => {
      session.isActive = false;
    });
    await user.save();

    // Log security event
    const { SecurityLog } = await import('@/lib/models/SecurityLog');
    await SecurityLog.create({
      user: user._id,
      action: 'PASSWORD_RESET_COMPLETED',
      severity: 'INFO',
      details: {
        ipAddress: request.ip || 'unknown'
      }
    });

    return successResponse(null, 'Password reset successful. Please log in with your new password.');

  } catch (error) {
    console.error('Reset password error:', error);
    return errors.serverError();
  }
}
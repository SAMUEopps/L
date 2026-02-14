// app/api/auth/admin/reset-password/route.ts

/**
 * POST /api/auth/admin/reset-password
 * 
 * Admin force reset user password.
 * Generates temporary password.
 * 
 * @access Admin only
 * 
 * @body {
 *   userId: string
 * }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     temporaryPassword: string
 *   },
 *   message: 'Password reset. User must change on next login.'
 * }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { User } from '@/lib/models/index';
import { authenticateRequest, hasPermission } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';
import { hashPassword, generateTempPassword } from '@/lib/utils/password';

export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    // Only admins can force reset
    if (auth.role !== 'ADMIN') {
      return errors.forbidden();
    }

    const body = await request.json();
    const { userId } = body;

    if (!userId) {
      return errors.validationError('User ID is required');
    }

    const user = await User.findById(userId).populate('staff');
    if (!user) {
      return errors.notFound('User');
    }

    // Generate temporary password
    const tempPassword = generateTempPassword();
    user.passwordHash = await hashPassword(tempPassword);
    user.mustChangePassword = true;
    
    // Invalidate all sessions
    user.sessions.forEach((session: any) => {
      session.isActive = false;
    });
    
    await user.save();

    // Log security event
    const { SecurityLog } = await import('@/lib/models/SecurityLog');
    await SecurityLog.create({
      user: user._id,
      action: 'ADMIN_PASSWORD_RESET',
      severity: 'HIGH',
      details: {
        resetBy: auth.userId,
        ipAddress: request.ip || 'unknown'
      }
    });

    // Notify user
    try {
      const { sendEmail } = await import('@/lib/services/notifications');
      await sendEmail({
        to: user.email,
        subject: 'Your Password Has Been Reset',
        html: `
          <h2>Password Reset by Administrator</h2>
          <p>An administrator has reset your password.</p>
          <p><strong>Temporary Password:</strong> ${tempPassword}</p>
          <p>You must change this password on your next login.</p>
          <p>If you didn't request this, contact your administrator immediately.</p>
        `
      });
    } catch (error) {
      console.error('Failed to send notification email:', error);
    }

    return successResponse(
      { temporaryPassword: tempPassword },
      'Password reset. User must change password on next login.'
    );

  } catch (error) {
    console.error('Admin reset password error:', error);
    return errors.serverError();
  }
}
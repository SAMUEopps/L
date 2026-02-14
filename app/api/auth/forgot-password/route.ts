// app/api/auth/forgot-password/route.ts

/**
 * POST /api/auth/forgot-password
 * 
 * Request password reset email.
 * 
 * @body {
 *   email: string
 * }
 * 
 * @response 200 {
 *   success: true,
 *   message: 'If email exists, reset instructions sent'
 * }
 * 
 * @security Always returns success to prevent email enumeration
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { User } from '@/lib/models/index';
import { successResponse } from '@/lib/utils/api-response';
import { generateSecureToken } from '@/lib/utils/password';
import { sendEmail } from '@/lib/services/notifications';

export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const body = await request.json();
    const { email } = body;

    if (!email) {
      return Response.json(
        { success: false, error: 'Email is required' },
        { status: 400 }
      );
    }

    const user = await User.findOne({ email: email.toLowerCase() });
    
    // Always return success to prevent email enumeration
    if (!user) {
      return successResponse(null, 'If this email exists, reset instructions have been sent');
    }

    // Generate reset token
    const resetToken = generateSecureToken(32);
    const resetExpires = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

    user.passwordResetToken = resetToken;
    user.passwordResetExpires = resetExpires;
    await user.save();

    // Send email
    try {
      await sendEmail({
        to: user.email,
        subject: 'Password Reset Request',
        html: `
          <h2>Password Reset</h2>
          <p>You requested a password reset for your Malex Business Manager account.</p>
          <p>Click the link below to reset your password (expires in 1 hour):</p>
          <a href="${process.env.NEXT_PUBLIC_APP_URL}/reset-password?token=${resetToken}" 
             style="padding: 12px 24px; background: #bf2c7e; color: white; text-decoration: none; border-radius: 4px;">
            Reset Password
          </a>
          <p>If you didn't request this, please ignore this email.</p>
        `
      });
    } catch (error) {
      console.error('Failed to send reset email:', error);
    }

    // Log security event
    const { SecurityLog } = await import('@/lib/models/SecurityLog');
    await SecurityLog.create({
      user: user._id,
      action: 'PASSWORD_RESET_REQUESTED',
      severity: 'INFO',
      details: {
        ipAddress: request.ip || 'unknown'
      }
    });

    return successResponse(null, 'If this email exists, reset instructions have been sent');

  } catch (error) {
    console.error('Forgot password error:', error);
    // Still return success to prevent enumeration
    return successResponse(null, 'If this email exists, reset instructions have been sent');
  }
}
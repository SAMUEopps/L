// app/api/auth/me/2fa/verify/route.ts

/**
 * POST /api/auth/me/2fa/verify
 * 
 * Verify 2FA code and enable two-factor authentication.
 * 
 * @headers Authorization: Bearer <token>
 * 
 * @body {
 *   code: string (6 digits from authenticator app)
 * }
 * 
 * @response 200 {
 *   success: true,
 *   message: '2FA enabled successfully'
 * }
 * 
 * @response 400 { success: false, error: 'Invalid verification code' }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { User } from '@/lib/models';
import { authenticateRequest } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';
import { authenticator } from 'otplib';

export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    const body = await request.json();
    const { code } = body;

    if (!code) {
      return errors.validationError('Verification code is required');
    }

    const user = await User.findById(auth.userId);
    if (!user) {
      return errors.notFound('User');
    }

    if (!user.twoFactorSecret) {
      return errors.badRequest('2FA setup not initiated');
    }

    // Verify code
    const isValid = authenticator.verify({
      token: code,
      secret: user.twoFactorSecret
    });

    if (!isValid) {
      return errors.unauthorized('Invalid verification code');
    }

    // Enable 2FA
    user.twoFactorEnabled = true;
    await user.save();

    // Log security event
    const { SecurityLog } = await import('@/lib/models/SecurityLog');
    await SecurityLog.create({
      user: user._id,
      action: '2FA_ENABLED',
      severity: 'INFO',
      details: {
        ipAddress: request.ip || 'unknown'
      }
    });

    return successResponse(null, 'Two-factor authentication enabled successfully');

  } catch (error) {
    console.error('2FA verify error:', error);
    return errors.serverError();
  }
}
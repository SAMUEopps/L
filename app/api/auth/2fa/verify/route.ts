// app/api/auth/2fa/verify/route.ts

/**
 * POST /api/auth/2fa/verify
 * 
 * Verify TOTP code for 2FA login.
 * 
 * @body {
 *   tempToken: string,
 *   code: string (6 digits)
 * }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     user: { ... },
 *     tokens: { accessToken, refreshToken, expiresIn }
 *   }
 * }
 * 
 * @response 401 { success: false, error: 'Invalid or expired code' }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { User } from '@/lib/models/index';
import { successResponse, errors } from '@/lib/utils/api-response';
import { generateTokens } from '@/lib/utils/jwt';
import { authenticator } from 'otplib';

export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const body = await request.json();
    const { tempToken, code } = body;

    if (!tempToken || !code) {
      return errors.validationError('Temporary token and code are required');
    }

    // Decode temp token to get userId
    const decoded = Buffer.from(tempToken, 'base64').toString('ascii');
    const [userId] = decoded.split(':');

    if (!userId) {
      return errors.unauthorized();
    }

    const user = await User.findById(userId).populate('staff');
    if (!user || !user.twoFactorEnabled || !user.twoFactorSecret) {
      return errors.unauthorized();
    }

    // Verify TOTP
    const isValid = authenticator.verify({
      token: code,
      secret: user.twoFactorSecret
    });

    if (!isValid) {
      // Log failed 2FA attempt
      const { SecurityLog } = await import('@/lib/models/SecurityLog');
      await SecurityLog.create({
        user: user._id,
        action: '2FA_FAILED',
        severity: 'WARNING',
        details: {
          ipAddress: request.ip || 'unknown'
        }
      });
      
      return errors.unauthorized('Invalid verification code');
    }

    // Reset failed attempts and update last login
    user.failedLoginAttempts = 0;
    user.lastLoginAt = new Date();

    // Generate tokens
    const tokens = generateTokens({
      userId: user._id.toString(),
      staffId: user.staff?._id?.toString() || user.staff?.toString(),
      employeeId: user.staff?.employeeId,
      role: user.role,
      roleLevel: user.roleLevel
    });

    // Save session
    user.sessions.push({
      token: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      deviceInfo: request.headers.get('user-agent') || 'unknown',
      ipAddress: request.ip || 'unknown',
      isActive: true,
      trusted: false,
      createdAt: new Date()
    });
    await user.save();

    // Log security event
    const { SecurityLog } = await import('@/lib/models/SecurityLog');
    await SecurityLog.create({
      user: user._id,
      action: '2FA_SUCCESS',
      severity: 'INFO',
      details: {
        ipAddress: request.ip || 'unknown'
      }
    });

    return successResponse({
      user: {
        id: user._id,
        email: user.email,
        role: user.role,
        permissions: user.permissions,
        staff: user.staff
      },
      tokens
    });

  } catch (error) {
    console.error('2FA verification error:', error);
    return errors.serverError();
  }
}
// app/api/auth/me/2fa/setup/route.ts

/**
 * POST /api/auth/me/2fa/setup
 * 
 * Setup two-factor authentication.
 * Generates secret and QR code.
 * 
 * @headers Authorization: Bearer <token>
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     secret: string,
 *     qrCodeUrl: string,
 *     backupCodes: string[]
 *   }
 * }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { User } from '@/lib/models';
import { authenticateRequest } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';
import { authenticator } from 'otplib';
import QRCode from 'qrcode';

export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    const user = await User.findById(auth.userId);
    if (!user) {
      return errors.notFound('User');
    }

    if (user.twoFactorEnabled) {
      return errors.conflict('2FA is already enabled');
    }

    // Generate secret
    const secret = authenticator.generateSecret();
    
    // Generate QR code
    const otpauthUrl = authenticator.keyuri(
      user.email,
      'Malex Business Manager',
      secret
    );
    
    const qrCodeUrl = await QRCode.toDataURL(otpauthUrl);

    // Generate backup codes
    const backupCodes = Array.from({ length: 10 }, () => 
      Math.random().toString(36).substring(2, 8).toUpperCase()
    );

    // Save secret temporarily (not enabled until verified)
    user.twoFactorSecret = secret;
    user.twoFactorBackupCodes = backupCodes.map((code: string) => ({
      code,
      used: false
    }));
    await user.save();

    // Log security event
    const { SecurityLog } = await import('@/lib/models/SecurityLog');
    await SecurityLog.create({
      user: user._id,
      action: '2FA_SETUP_INITIATED',
      severity: 'INFO',
      details: {
        ipAddress: request.ip || 'unknown'
      }
    });

    return successResponse({
      secret, // Only show once
      qrCodeUrl,
      backupCodes // Only show once
    }, 'Scan QR code with your authenticator app and verify to enable 2FA');

  } catch (error) {
    console.error('2FA setup error:', error);
    return errors.serverError();
  }
}
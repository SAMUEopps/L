// app/api/auth/login/pin/route.ts

/**
 * POST /api/auth/login/pin
 * 
 * Quick login using PIN for floor staff.
 * Restricted to CASHIER, SALES, WAREHOUSE roles.
 * 
 * @body {
 *   employeeId: string,
 *   pin: string
 * }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     user: { id, email, role, staff },
 *     tokens: { accessToken, refreshToken, expiresIn }
 *   }
 * }
 * 
 * @response 403 { success: false, error: 'PIN login not allowed for this role' }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { User } from '@/lib/models';
import { Staff } from '@/lib/models/Staff';
import { successResponse, errors } from '@/lib/utils/api-response';
import { comparePin } from '@/lib/utils/password';
import { generateTokens } from '@/lib/utils/jwt';

const PIN_ALLOWED_ROLES = ['CASHIER', 'SALES', 'WAREHOUSE', 'DELIVERY'];

export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const body = await request.json();
    const { employeeId, pin } = body;

    if (!employeeId || !pin) {
      return errors.validationError('Employee ID and PIN are required');
    }

    // Find staff by employee ID
    const staff = await Staff.findOne({ employeeId: employeeId.toUpperCase() });
    if (!staff) {
      return errors.unauthorized();
    }

    // Check if role allows PIN login
    if (!PIN_ALLOWED_ROLES.includes(staff.role)) {
      return errors.forbidden('PIN login not allowed for this role. Use email/password.');
    }

    // Find associated user
    const user = await User.findOne({ staff: staff._id });
    if (!user) {
      return errors.unauthorized();
    }

    if (user.status !== 'ACTIVE') {
      return errors.forbidden(`Account is ${user.status.toLowerCase()}`);
    }

    // Verify PIN
    if (!user.pinHash) {
      return errors.forbidden('PIN not set up. Use standard login.');
    }

    const isValid = await comparePin(pin, user.pinHash);
    if (!isValid) {
      // Log failed attempt
      const { SecurityLog } = await import('@/lib/models/SecurityLog');
      await SecurityLog.create({
        user: user._id,
        action: 'PIN_LOGIN_FAILED',
        severity: 'WARNING',
        details: {
          employeeId,
          ipAddress: request.ip || 'unknown'
        }
      });
      
      return errors.unauthorized();
    }

    // Update last login
    user.lastLoginAt = new Date();
    await user.save();

    // Generate tokens with shorter expiry for PIN login
    const tokens = generateTokens({
      userId: user._id.toString(),
      staffId: staff._id.toString(),
      employeeId: staff.employeeId,
      role: user.role,
      roleLevel: user.roleLevel
    });

    // Save session
    user.sessions.push({
      token: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      deviceInfo: `PIN Login - ${request.headers.get('user-agent') || 'unknown'}`,
      ipAddress: request.ip || 'unknown',
      isActive: true,
      trusted: false,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 12 * 60 * 60 * 1000) // 12 hours for PIN login
    });
    await user.save();

    // Log security event
    const { SecurityLog } = await import('@/lib/models/SecurityLog');
    await SecurityLog.create({
      user: user._id,
      action: 'PIN_LOGIN_SUCCESS',
      severity: 'INFO',
      details: {
        employeeId,
        ipAddress: request.ip || 'unknown'
      }
    });

    return successResponse({
      user: {
        id: user._id,
        email: user.email,
        role: user.role,
        staff: {
          firstName: staff.firstName,
          lastName: staff.lastName,
          employeeId: staff.employeeId
        }
      },
      tokens
    });

  } catch (error) {
    console.error('PIN login error:', error);
    return errors.serverError();
  }
}
// app/api/auth/login/route.ts

/**
 * POST /api/auth/login
 * 
 * Authenticate user with email and password.
 * 
 * @body {
 *   email: string,
 *   password: string,
 *   rememberMe?: boolean
 * }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     user: { id, email, role, permissions },
 *     tokens: { accessToken, refreshToken, expiresIn },
 *     requires2FA?: boolean
 *   }
 * }
 * 
 * @response 401 { success: false, error: 'Invalid credentials' }
 * @response 403 { success: false, error: 'Account is locked/suspended' }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { User } from '@/lib/models';
import { successResponse, errors } from '@/lib/utils/api-response';
import { comparePassword } from '@/lib/utils/password';
import { generateTokens } from '@/lib/utils/jwt';

export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const body = await request.json();
    const { email, password, rememberMe = false } = body;

    if (!email || !password) {
      return errors.validationError('Email and password are required');
    }

    // Find user
    const user = await User.findOne({ email: email.toLowerCase() })
      .populate('staff', 'firstName lastName employeeId');

    if (!user) {
      return errors.unauthorized();
    }

    // Check account status
    if (user.status === 'SUSPENDED') {
      return errors.forbidden('Account is suspended. Contact administrator.');
    }

    if (user.status === 'LOCKED') {
      const lockDuration = 30 * 60 * 1000; // 30 minutes
      if (user.lockedUntil && new Date() < user.lockedUntil) {
        const minutesLeft = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60000);
        return errors.forbidden(`Account is locked. Try again in ${minutesLeft} minutes.`);
      } else {
        user.status = 'ACTIVE';
        user.failedLoginAttempts = 0;
        user.lockedUntil = undefined;
      }
    }

    // Verify password
    const isValid = await comparePassword(password, user.passwordHash);
    
    if (!isValid) {
      user.failedLoginAttempts = (user.failedLoginAttempts || 0) + 1;
      
      // Lock account after 5 failed attempts
      if (user.failedLoginAttempts >= 5) {
        user.status = 'LOCKED';
        user.lockedUntil = new Date(Date.now() + 30 * 60 * 1000);
        await user.save();
        
        // Log security event
        const { SecurityLog } = await import('@/lib/models/SecurityLog');
        await SecurityLog.create({
          user: user._id,
          action: 'ACCOUNT_LOCKED',
          severity: 'HIGH',
          details: {
            reason: 'Too many failed login attempts',
            ipAddress: request.ip || 'unknown'
          }
        });
        
        return errors.forbidden('Account locked due to too many failed attempts. Try again in 30 minutes.');
      }
      
      await user.save();
      return errors.unauthorized();
    }

    // Check if 2FA is required
    if (user.twoFactorEnabled) {
      return successResponse({
        requires2FA: true,
        tempToken: generateTemp2FAToken(user._id.toString())
      });
    }

    // Reset failed attempts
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
    const session = {
      token: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      deviceInfo: request.headers.get('user-agent') || 'unknown',
      ipAddress: request.ip || 'unknown',
      isActive: true,
      trusted: rememberMe,
      createdAt: new Date(),
      expiresAt: rememberMe ? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) : undefined
    };
    
    user.sessions.push(session);
    await user.save();

    // Log security event
    const { SecurityLog } = await import('@/lib/models/SecurityLog');
    await SecurityLog.create({
      user: user._id,
      action: 'LOGIN_SUCCESS',
      severity: 'INFO',
      details: {
        method: 'PASSWORD',
        ipAddress: request.ip || 'unknown',
        userAgent: request.headers.get('user-agent')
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
    console.error('Login error:', error);
    return errors.serverError();
  }
}

function generateTemp2FAToken(userId: string): string {
  // Simple temporary token for 2FA flow - in production use proper JWT with short expiry
  return Buffer.from(`${userId}:${Date.now()}`).toString('base64');
}
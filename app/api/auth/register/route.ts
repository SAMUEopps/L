// app/api/auth/register/route.ts

/**
 * POST /api/auth/register
 * 
 * Complete staff registration using invitation token.
 * 
 * @body {
 *   token: string,
 *   password: string,
 *   confirmPassword: string,
 *   pin: string (4-6 digits),
 *   acceptedTerms: boolean
 * }
 * 
 * @response 201 {
 *   success: true,
 *   data: {
 *     user: { id, email, role, staffId },
 *     tokens: { accessToken, refreshToken, expiresIn }
 *   }
 * }
 * 
 * @response 400 { success: false, error: 'Passwords do not match' }
 * @response 404 { success: false, error: 'Invalid or expired token' }
 * @response 409 { success: false, error: 'User already exists' }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { User, Invitation } from '@/lib/models';
import { Staff } from '@/lib/models/Staff';
import { successResponse, createdResponse, errors } from '@/lib/utils/api-response';
import { hashPassword, hashPin, validatePasswordStrength } from '@/lib/utils/password';
import { generateTokens } from '@/lib/utils/jwt';

export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const body = await request.json();
    const { token, password, confirmPassword, pin, acceptedTerms } = body;

    // Validation
    if (!token || !password || !confirmPassword || !pin) {
      return errors.validationError('All fields are required');
    }

    if (password !== confirmPassword) {
      return errors.validationError('Passwords do not match');
    }

    if (!acceptedTerms) {
      return errors.validationError('You must accept the terms and conditions');
    }

    const passwordCheck = validatePasswordStrength(password);
    if (!passwordCheck.valid) {
      return errors.validationError(passwordCheck.message!);
    }

    if (!/^\d{4,6}$/.test(pin)) {
      return errors.validationError('PIN must be 4-6 digits');
    }

    // Validate invitation
    const invitation = await Invitation.findOne({ token })
      .populate('staff');

    if (!invitation || invitation.status !== 'PENDING') {
      return errors.notFound('Invalid or expired invitation');
    }

    if (new Date() > invitation.expiresAt) {
      invitation.status = 'EXPIRED';
      await invitation.save();
      return errorResponse('Invitation has expired', 410);
    }

    // Check if user already exists
    const existingUser = await User.findOne({ staff: invitation.staff._id });
    if (existingUser) {
      return errors.conflict('User already registered for this staff member');
    }

    // Hash credentials
    const passwordHash = await hashPassword(password);
    const pinHash = await hashPin(pin);

    // Get staff details
    const staff = invitation.staff as any;

    // Create user
    const user = await User.create({
      staff: staff._id,
      email: invitation.email.toLowerCase(),
      passwordHash,
      pinHash,
      role: staff.role,
      roleLevel: staff.roleLevel,
      status: 'ACTIVE',
      permissions: staff.defaultPermissions || [],
      acceptedTermsAt: new Date(),
      registeredAt: new Date(),
      sessions: []
    });

    // Mark invitation as accepted
    invitation.status = 'ACCEPTED';
    invitation.acceptedAt = new Date();
    invitation.acceptedBy = user._id;
    await invitation.save();

    // Update staff with user reference
    await Staff.findByIdAndUpdate(staff._id, {
      user: user._id,
      status: 'ACTIVE'
    });

    // Generate tokens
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
      action: 'USER_REGISTERED',
      severity: 'INFO',
      details: {
        invitationId: invitation._id,
        ipAddress: request.ip || 'unknown',
        userAgent: request.headers.get('user-agent')
      }
    });

    return createdResponse({
      user: {
        id: user._id,
        email: user.email,
        role: user.role,
        staffId: staff._id,
        employeeId: staff.employeeId
      },
      tokens
    }, 'Registration completed successfully');

  } catch (error) {
    console.error('Registration error:', error);
    return errors.serverError();
  }
}

function errorResponse(message: string, status: number) {
  return Response.json({ success: false, error: message }, { status });
}
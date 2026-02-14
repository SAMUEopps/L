// app/api/auth/refresh/route.ts

/**
 * POST /api/auth/refresh
 * 
 * Refresh access token using refresh token.
 * 
 * @body {
 *   refreshToken: string
 * }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     accessToken: string,
 *     refreshToken: string,
 *     expiresIn: number
 *   }
 * }
 * 
 * @response 401 { success: false, error: 'Invalid or expired refresh token' }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { User } from '@/lib/models';
import { successResponse, errors } from '@/lib/utils/api-response';
import { verifyRefreshToken, generateTokens } from '@/lib/utils/jwt';

export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const body = await request.json();
    const { refreshToken } = body;

    if (!refreshToken) {
      return errors.validationError('Refresh token is required');
    }

    // Verify refresh token
    const decoded = verifyRefreshToken(refreshToken);
    if (!decoded) {
      return errors.unauthorized('Invalid or expired refresh token');
    }

    const { userId, sessionId } = decoded;

    // Find user and session
    const user = await User.findById(userId);
    if (!user) {
      return errors.unauthorized();
    }

    const sessionIndex = user.sessions.findIndex((s: any) => 
      s.refreshToken === refreshToken && s.isActive
    );

    if (sessionIndex === -1) {
      return errors.unauthorized('Session not found or inactive');
    }

    // Check if session is expired
    const session = user.sessions[sessionIndex];
    if (session.expiresAt && new Date() > session.expiresAt) {
      session.isActive = false;
      await user.save();
      return errors.unauthorized('Session expired');
    }

    // Generate new tokens
    const tokens = generateTokens({
      userId: user._id.toString(),
      staffId: user.staff?.toString(),
      employeeId: user.staff?.employeeId,
      role: user.role,
      roleLevel: user.roleLevel,
      sessionId
    });

    // Update session with new tokens
    user.sessions[sessionIndex].token = tokens.accessToken;
    user.sessions[sessionIndex].refreshToken = tokens.refreshToken;
    user.sessions[sessionIndex].lastRefreshedAt = new Date();
    await user.save();

    return successResponse({
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresIn: tokens.expiresIn
    });

  } catch (error) {
    console.error('Token refresh error:', error);
    return errors.serverError();
  }
}
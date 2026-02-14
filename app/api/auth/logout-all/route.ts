// app/api/auth/logout-all/route.ts

/**
 * POST /api/auth/logout-all
 * 
 * Logout all active sessions except current.
 * 
 * @headers Authorization: Bearer <token>
 * 
 * @response 200 {
 *   success: true,
 *   data: { loggedOutCount: number },
 *   message: 'Logged out of X other sessions'
 * }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { User } from '@/lib/models';
import { authenticateRequest } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';

export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    const user = await User.findById(auth.userId);
    if (!user) {
      return errors.unauthorized();
    }

    const currentToken = request.headers.get('authorization')?.split(' ')[1];
    let loggedOutCount = 0;

    // Deactivate all sessions except current
    user.sessions.forEach((session: any) => {
      if (session.token !== currentToken && session.isActive) {
        session.isActive = false;
        session.loggedOutAt = new Date();
        loggedOutCount++;
      }
    });

    await user.save();

    // Log security event
    const { SecurityLog } = await import('@/lib/models/SecurityLog');
    await SecurityLog.create({
      user: user._id,
      action: 'LOGOUT_ALL',
      severity: 'WARNING',
      details: {
        loggedOutCount,
        keptSession: auth.sessionId,
        ipAddress: request.ip || 'unknown'
      }
    });

    return successResponse(
      { loggedOutCount },
      `Logged out of ${loggedOutCount} other session${loggedOutCount !== 1 ? 's' : ''}`
    );

  } catch (error) {
    console.error('Logout all error:', error);
    return errors.serverError();
  }
}
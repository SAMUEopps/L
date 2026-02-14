// app/api/auth/logout/route.ts

/**
 * POST /api/auth/logout
 * 
 * Logout current session.
 * 
 * @headers Authorization: Bearer <token>
 * 
 * @response 200 { success: true, message: 'Logged out successfully' }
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

    // Deactivate current session
    const sessionIndex = user.sessions.findIndex((s: any) => s.token === request.headers.get('authorization')?.split(' ')[1]);
    
    if (sessionIndex !== -1) {
      user.sessions[sessionIndex].isActive = false;
      user.sessions[sessionIndex].loggedOutAt = new Date();
      await user.save();
    }

    // Log security event
    const { SecurityLog } = await import('@/lib/models/SecurityLog');
    await SecurityLog.create({
      user: user._id,
      action: 'LOGOUT',
      severity: 'INFO',
      details: {
        sessionId: auth.sessionId,
        ipAddress: request.ip || 'unknown'
      }
    });

    return successResponse(null, 'Logged out successfully');

  } catch (error) {
    console.error('Logout error:', error);
    return errors.serverError();
  }
}
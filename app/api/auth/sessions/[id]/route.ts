// app/api/auth/sessions/[id]/route.ts

/**
 * DELETE /api/auth/sessions/:id
 * 
 * Revoke a specific session.
 * 
 * @headers Authorization: Bearer <token>
 * 
 * @response 200 { success: true, message: 'Session revoked' }
 * @response 403 { success: false, error: 'Cannot revoke current session' }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { User } from '@/lib/models';
import { authenticateRequest } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';

interface Params {
  params: { id: string };
}

export async function DELETE(request: NextRequest, { params }: Params) {
  try {
    await dbConnect();

    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    const { id } = params;
    const user = await User.findById(auth.userId);
    
    if (!user) {
      return errors.notFound('User');
    }

    // Find session
    const sessionIndex = user.sessions.findIndex((s: any) => s._id.toString() === id);
    
    if (sessionIndex === -1) {
      return errors.notFound('Session');
    }

    // Prevent revoking current session
    const currentToken = request.headers.get('authorization')?.split(' ')[1];
    if (user.sessions[sessionIndex].token === currentToken) {
      return errors.forbidden('Cannot revoke current session. Use logout instead.');
    }

    // Revoke session
    user.sessions[sessionIndex].isActive = false;
    user.sessions[sessionIndex].revokedAt = new Date();
    await user.save();

    // Log security event
    const { SecurityLog } = await import('@/lib/models/SecurityLog');
    await SecurityLog.create({
      user: user._id,
      action: 'SESSION_REVOKED',
      severity: 'INFO',
      details: {
        revokedSessionId: id,
        ipAddress: request.ip || 'unknown'
      }
    });

    return successResponse(null, 'Session revoked successfully');

  } catch (error) {
    console.error('Revoke session error:', error);
    return errors.serverError();
  }
}
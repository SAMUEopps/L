// app/api/auth/sessions/route.ts

/**
 * GET /api/auth/sessions
 * 
 * List all active sessions for current user.
 * 
 * @headers Authorization: Bearer <token>
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     currentSessionId: string,
 *     sessions: [{
 *       id: string,
 *       deviceInfo: string,
 *       ipAddress: string,
 *       createdAt: Date,
 *       lastActiveAt: Date,
 *       trusted: boolean,
 *       isCurrent: boolean
 *     }]
 *   }
 * }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { User } from '@/lib/models';
import { authenticateRequest } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';

export async function GET(request: NextRequest) {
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

    const currentToken = request.headers.get('authorization')?.split(' ')[1];

    const sessions = user.sessions
      .filter((s: any) => s.isActive)
      .map((s: any) => ({
        id: s._id,
        deviceInfo: s.deviceInfo,
        ipAddress: s.ipAddress,
        createdAt: s.createdAt,
        lastActiveAt: s.lastRefreshedAt || s.createdAt,
        trusted: s.trusted,
        isCurrent: s.token === currentToken
      }));

    return successResponse({
      currentSessionId: auth.sessionId,
      sessions
    });

  } catch (error) {
    console.error('List sessions error:', error);
    return errors.serverError();
  }
}
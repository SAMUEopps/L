// app/api/auth/sessions/[id]/trust/route.ts

/**
 * POST /api/auth/sessions/:id/trust
 * 
 * Mark a session as trusted (skip 2FA for 30 days).
 * 
 * @headers Authorization: Bearer <token>
 * 
 * @response 200 { success: true, message: 'Session marked as trusted' }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { User } from '@/lib/models';
import { authenticateRequest } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';

interface Params {
  params: { id: string };
}

export async function POST(request: NextRequest, { params }: Params) {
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

    const session = user.sessions.id(id);
    if (!session) {
      return errors.notFound('Session');
    }

    session.trusted = true;
    session.trustedAt = new Date();
    session.expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000); // 30 days
    await user.save();

    return successResponse(null, 'Session marked as trusted for 30 days');

  } catch (error) {
    console.error('Trust session error:', error);
    return errors.serverError();
  }
}
// app/api/auth/invite/validate/route.ts

/**
 * GET /api/auth/invite/validate
 * 
 * Validate an invitation token before registration.
 * 
 * @query { token: string }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     valid: true,
 *     staff: { firstName, lastName, role, department, employeeId },
 *     email: string,
 *     expiresAt: Date
 *   }
 * }
 * 
 * @response 400 { success: false, error: 'Token is required' }
 * @response 404 { success: false, error: 'Invalid or expired token' }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { Invitation } from '@/lib/models';
import { Staff } from '@/lib/models/Staff';
import { successResponse, errors } from '@/lib/utils/api-response';

export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const { searchParams } = new URL(request.url);
    const token = searchParams.get('token');

    if (!token) {
      return errors.validationError('Token is required');
    }

    const invitation = await Invitation.findOne({ token })
      .populate('staff', 'firstName lastName role department employeeId');

    if (!invitation) {
      return errors.notFound('Invitation');
    }

    if (invitation.status !== 'PENDING') {
      return errorResponse(`Invitation is ${invitation.status.toLowerCase()}`, 410);
    }

    if (new Date() > invitation.expiresAt) {
      invitation.status = 'EXPIRED';
      await invitation.save();
      return errorResponse('Invitation has expired', 410);
    }

    return successResponse({
      valid: true,
      staff: invitation.staff,
      email: invitation.email,
      expiresAt: invitation.expiresAt
    });

  } catch (error) {
    console.error('Validate invitation error:', error);
    return errors.serverError();
  }
}

function errorResponse(message: string, status: number) {
  return Response.json({ success: false, error: message }, { status });
}
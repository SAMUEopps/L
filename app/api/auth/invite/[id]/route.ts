// app/api/auth/invite/[id]/route.ts

/**
 * DELETE /api/auth/invite/:id
 * 
 * Revoke (cancel) a pending invitation.
 * 
 * @access Original inviter or Admin
 * 
 * @response 200 { success: true, message: 'Invitation revoked' }
 * @response 403 { success: false, error: 'Not authorized' }
 * @response 404 { success: false, error: 'Invitation not found' }
 * @response 409 { success: false, error: 'Invitation already accepted' }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { Invitation } from '@/lib/models';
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

    const invitation = await Invitation.findById(id);
    if (!invitation) {
      return errors.notFound('Invitation');
    }

    // Authorization check
    if (invitation.invitedBy.toString() !== auth.userId && auth.role !== 'ADMIN') {
      return errors.forbidden();
    }

    if (invitation.status === 'ACCEPTED') {
      return errors.conflict('Cannot revoke accepted invitation');
    }

    if (invitation.status === 'REVOKED') {
      return errors.conflict('Invitation already revoked');
    }

    invitation.status = 'REVOKED';
    invitation.revokedAt = new Date();
    invitation.revokedBy = auth.userId;
    await invitation.save();

    // Log security event
    const { SecurityLog } = await import('@/lib/models/SecurityLog');
    await SecurityLog.create({
      user: auth.userId,
      action: 'INVITE_REVOKED',
      severity: 'WARNING',
      details: {
        invitationId: id,
        staffId: invitation.staff,
        ipAddress: request.ip || 'unknown'
      }
    });

    return successResponse(null, 'Invitation revoked successfully');

  } catch (error) {
    console.error('Revoke invitation error:', error);
    return errors.serverError();
  }
}
// app/api/auth/invite/[id]/resend/route.ts

/**
 * POST /api/auth/invite/:id/resend
 * 
 * Resend an existing invitation with a new token.
 * Invalidates the previous token.
 * 
 * @access Original inviter or Admin
 * 
 * @response 200 { success: true, data: { invitationId, expiresAt, sentVia } }
 * @response 403 { success: false, error: 'Not authorized to resend this invitation' }
 * @response 404 { success: false, error: 'Invitation not found' }
 * @response 409 { success: false, error: 'Invitation already accepted' }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { Invitation } from '@/lib/models';
import { authenticateRequest } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';
import { generateSecureToken } from '@/lib/utils/password';
import { sendSMS, sendEmail } from '@/lib/services/notifications';

interface Params {
  params: { id: string };
}

export async function POST(request: NextRequest, { params }: Params) {
  try {
    await dbConnect();

    // Authenticate
    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    const { id } = params;

    // Find invitation
    const invitation = await Invitation.findById(id);
    if (!invitation) {
      return errors.notFound('Invitation');
    }

    // Check authorization (original inviter or admin)
    if (invitation.invitedBy.toString() !== auth.userId && auth.role !== 'ADMIN') {
      return errors.forbidden();
    }

    // Check status
    if (invitation.status === 'ACCEPTED') {
      return errors.conflict('Invitation already accepted');
    }

    if (invitation.status === 'REVOKED') {
      return errors.conflict('Invitation has been revoked');
    }

    // Generate new token
    const newToken = generateSecureToken(32);
        // Update invitation
    invitation.token = newToken;
    invitation.expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000);
    invitation.status = 'PENDING';
    invitation.resentAt = new Date();
    invitation.resentBy = auth.userId;
    await invitation.save();

    // Get staff details for notification
    const { Staff } = await import('@/lib/models/Staff');
    const staff = await Staff.findById(invitation.staff);

    // Resend notifications
    const sentVia: string[] = [];
    
    try {
      await sendSMS(invitation.phone, `
Your invitation to Malex Business Manager has been resent.
New token: ${newToken.slice(0, 8)}
Complete registration: ${process.env.NEXT_PUBLIC_APP_URL}/register?token=${newToken}
      `.trim());
      sentVia.push('SMS');
    } catch (error) {
      console.error('SMS resend failed:', error);
    }

    try {
      await sendEmail({
        to: invitation.email,
        subject: 'Reminder: Complete Your Malex Registration',
        html: `
          <h2>Registration Reminder</h2>
          <p>This is a reminder to complete your registration for Malex Business Manager.</p>
          <p>Your new registration link:</p>
          <a href="${process.env.NEXT_PUBLIC_APP_URL}/register?token=${newToken}" 
             style="padding: 12px 24px; background: #bf2c7e; color: white; text-decoration: none; border-radius: 4px;">
            Complete Registration
          </a>
          <p>New token: <code>${newToken}</code></p>
          <p>Expires: ${invitation.expiresAt.toLocaleString()}</p>
        `
      });
      sentVia.push('EMAIL');
    } catch (error) {
      console.error('Email resend failed:', error);
    }

    // Log security event
    const { SecurityLog } = await import('@/lib/models/SecurityLog');
    await SecurityLog.create({
      user: auth.userId,
      action: 'INVITE_RESENT',
      severity: 'INFO',
      details: {
        invitationId: id,
        sentVia,
        ipAddress: request.ip || 'unknown'
      }
    });

    return successResponse({
      invitationId: invitation._id,
      expiresAt: invitation.expiresAt,
      sentVia
    }, 'Invitation resent successfully');

  } catch (error) {
    console.error('Resend invitation error:', error);
    return errors.serverError();
  }
}
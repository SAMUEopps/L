// app/api/auth/security-log/[id]/acknowledge/route.ts

/**
 * POST /api/auth/security-log/:id/acknowledge
 * 
 * Acknowledge a security alert.
 * 
 * @access Admin, or log owner
 * 
 * @body { notes?: string }
 * 
 * @response 200 { success: true, message: 'Alert acknowledged' }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { SecurityLog } from '@/lib/models/SecurityLog';
import { authenticateRequest, hasPermission } from '@/lib/middleware/auth';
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
    const { notes } = await request.json();

    const log = await SecurityLog.findById(id);
    if (!log) {
      return errors.notFound('Log entry');
    }

    // Check authorization
    const isOwner = log.user?.toString() === auth.userId;
    const canManageLogs = hasPermission(auth, 'SECURITY_LOG', 'UPDATE');

    if (!isOwner && !canManageLogs) {
      return errors.forbidden();
    }

    log.acknowledged = true;
    log.acknowledgedBy = auth.userId;
    log.acknowledgedAt = new Date();
    log.acknowledgmentNotes = notes;

    await log.save();

    return successResponse(null, 'Security alert acknowledged');

  } catch (error) {
    console.error('Acknowledge log error:', error);
    return errors.serverError();
  }
}
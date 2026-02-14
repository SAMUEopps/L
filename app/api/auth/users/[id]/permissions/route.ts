// app/api/auth/users/[id]/permissions/route.ts

/**
 * PATCH /api/auth/users/:id/permissions
 * 
 * Update user custom permissions.
 * 
 * @access Admin, Manager
 * 
 * @body {
 *   permissions: [
 *     {
 *       resource: string,
 *       actions: string[],
 *       conditions?: object
 *     }
 *   ],
 *   mode: 'replace' | 'merge' | 'remove'
 * }
 * 
 * @response 200 { success: true, data: updatedPermissions }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { User } from '@/lib/models';
import { authenticateRequest, hasPermission } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';
import { SecurityLog } from '@/lib/models/SecurityLog';

interface Params {
  params: { id: string };
}

export async function PATCH(request: NextRequest, { params }: Params) {
  try {
    await dbConnect();

    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    if (!hasPermission(auth, 'USERS', 'UPDATE')) {
      return errors.forbidden();
    }

    const { id } = params;
    const { permissions, mode = 'merge' } = await request.json();

    if (!permissions || !Array.isArray(permissions)) {
      return errors.validationError('Permissions array required');
    }

    const user = await User.findById(id);
    if (!user) {
      return errors.notFound('User');
    }

    // Cannot modify own permissions (prevents lockout)
    if (id === auth.userId) {
      return errors.forbidden('Cannot modify your own permissions');
    }

    let updatedPermissions = [...user.permissions];

    switch (mode) {
      case 'replace':
        updatedPermissions = permissions;
        break;
      case 'merge':
        // Merge by resource, newer overwrites older
        const permMap = new Map(updatedPermissions.map(p => [p.resource, p]));
        permissions.forEach(p => permMap.set(p.resource, p));
        updatedPermissions = Array.from(permMap.values());
        break;
      case 'remove':
        const resourcesToRemove = permissions.map(p => p.resource);
        updatedPermissions = updatedPermissions.filter(
          p => !resourcesToRemove.includes(p.resource)
        );
        break;
    }

    user.permissions = updatedPermissions;
    await user.save();

    await SecurityLog.create({
      user: auth.userId,
      action: 'PERMISSIONS_UPDATED',
      severity: 'WARNING',
      details: {
        targetUser: id,
        mode,
        resources: permissions.map(p => p.resource),
        ipAddress: request.ip
      }
    });

    return successResponse({
      permissions: updatedPermissions
    }, 'Permissions updated');

  } catch (error) {
    console.error('Permissions update error:', error);
    return errors.serverError();
  }
}
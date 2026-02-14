// app/api/auth/users/[id]/role/route.ts

/**
 * PATCH /api/auth/users/:id/role
 * 
 * Update user role and permissions.
 * 
 * @access Admin only
 * 
 * @body {
 *   role: string,
 *   roleLevel?: number,
 *   permissions?: Permission[]
 * }
 * 
 * @response 200 { success: true, data: updatedUser }
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import { User } from '@/lib/models';
import { authenticateRequest } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';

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

    // Only admins can change roles
    if (auth.role !== 'ADMIN') {
      return errors.forbidden();
    }

    const { id } = params;
    const body = await request.json();
    const { role, roleLevel, permissions } = body;

    if (!role) {
      return errors.validationError('Role is required');
    }

    const user = await User.findById(id);
    if (!user) {
      return errors.notFound('User');
    }

    // Prevent self-demotion from admin
    if (id === auth.userId && role !== 'ADMIN') {
      return errors.forbidden('Cannot demote yourself from admin');
    }

    const oldRole = user.role;
    
    user.role = role;
    if (roleLevel !== undefined) user.roleLevel = roleLevel;
    if (permissions) user.permissions = permissions;

    await user.save();

    // Update staff record too
    await (await import('@/lib/models/Staff')).Staff.findByIdAndUpdate(user.staff, {
      role,
      roleLevel: roleLevel || user.roleLevel
    });

    // Log security event
    const { SecurityLog } = await import('@/lib/models/SecurityLog');
    await SecurityLog.create({
      user: id,
      action: 'ROLE_CHANGED',
      severity: 'HIGH',
      details: {
        oldRole,
        newRole: role,
        changedBy: auth.userId,
        ipAddress: request.ip || 'unknown'
      }
    });

    return successResponse({
      id: user._id,
      role: user.role,
      roleLevel: user.roleLevel,
      permissions: user.permissions
    }, 'Role updated successfully');

  } catch (error) {
    console.error('Update role error:', error);
    return errors.serverError();
  }
}
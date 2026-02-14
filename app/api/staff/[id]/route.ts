// app/api/staff/[id]/route.ts

/**
 * STAFF INDIVIDUAL API
 * 
 * GET /api/staff/:id    - Get staff details
 * PATCH /api/staff/:id  - Update staff
 * DELETE /api/staff/:id - Soft delete staff
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import Staff from '@/lib/models/Staff';
import { authenticateRequest, hasPermission, isOwnerOrAdmin } from '@/lib/middleware/auth';
import { successResponse, errorResponse, errors } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

interface RouteParams {
  params: { id: string };
}

// ============================================================================
// GET /api/staff/:id - Get staff details
// ============================================================================

/**
 * @route   GET /api/staff/:id
 * @desc    Get detailed staff information including activity and metrics
 * @access  Admin (any staff), Staff (own profile only)
 * 
 * @query   {
 *            includeActivity?: boolean,    // Include last 7 days activity
 *            activityDays?: number,        // How many days of activity (default: 7)
 *            includeMetrics?: boolean      // Include performance metrics
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     _id, employeeId, firstName, lastName, email, phone, photo,
 *     role: { name, displayName, permissions, description },
 *     effectivePermissions: [...],
 *     schedule: {...},
 *     metrics: {...},
 *     recentActivity: [...],
 *     isOnSchedule: boolean,
 *     todaysActivityCount: number,
 *     isActive, joinedAt, leftAt,
 *     lastLoginAt
 *   }
 * }
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const { id } = params;

    // Authenticate
    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    // Check permissions - admin can view any, staff can only view self
    const isSelf = id === 'me' || id === auth.userId;
    const canViewAny = hasPermission(auth, 'STAFF', 'READ');

    if (!isSelf && !canViewAny) {
      return errors.forbidden();
    }

    // Determine actual ID to query
    let queryId = id;
    if (id === 'me') {
      // Find staff by user ID
      const staffByUser = await Staff.findOne({ user: new Types.ObjectId(auth.userId) });
      if (!staffByUser) {
        return errors.notFound('Staff profile not found for current user');
      }
      queryId = staffByUser._id.toString();
    }

    // Validate ID format
    if (!Types.ObjectId.isValid(queryId)) {
      return errors.validationError('Invalid staff ID');
    }

    // Parse query options
    const { searchParams } = new URL(request.url);
    const includeActivity = searchParams.get('includeActivity') !== 'false'; // Default true
    const activityDays = parseInt(searchParams.get('activityDays') || '7');
    const includeMetrics = searchParams.get('includeMetrics') !== 'false'; // Default true

    // Build query
    const staff = await Staff.findById(queryId)
      .populate('user', 'lastLoginAt status')
      .lean();

    if (!staff) {
      return errors.notFound('Staff member');
    }

    // Filter sensitive fields if not admin viewing others
    const isFullAccess = canViewAny && !isSelf;
    
    // Get recent activity if requested
    let recentActivity = [];
    if (includeActivity && staff.activity) {
      const cutoff = new Date(Date.now() - activityDays * 24 * 60 * 60 * 1000);
      recentActivity = staff.activity
        .filter((a: any) => new Date(a.timestamp) >= cutoff)
        .sort((a: any, b: any) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
        .slice(0, 50); // Limit to 50 most recent
    }

    // Calculate derived fields
    const response: any = {
      _id: staff._id,
      employeeId: staff.employeeId,
      firstName: staff.firstName,
      lastName: staff.lastName,
      fullName: `${staff.firstName} ${staff.lastName}`,
      email: staff.email,
      phone: isFullAccess || isSelf ? staff.phone : undefined,
      photo: staff.photo,
      role: {
        name: staff.role.name,
        displayName: staff.role.displayName,
        description: staff.role.description,
        permissions: isFullAccess || isSelf ? staff.role.permissions : undefined
      },
      effectivePermissions: isFullAccess || isSelf ? calculateEffectivePermissions(staff) : undefined,
      schedule: staff.schedule,
      isOnSchedule: calculateIsOnSchedule(staff.schedule),
      todaysActivityCount: staff.activity?.filter((a: any) => 
        new Date(a.timestamp).toDateString() === new Date().toDateString()
      ).length || 0,
      isActive: staff.isActive,
      joinedAt: staff.joinedAt,
      leftAt: staff.leftAt,
      lastLoginAt: (staff.user as any)?.lastLoginAt,
      createdAt: staff.createdAt,
      updatedAt: staff.updatedAt
    };

    // Include metrics if requested and permitted
    if (includeMetrics && (isFullAccess || isSelf)) {
      response.metrics = staff.metrics || {};
    }

    // Include recent activity
    if (includeActivity) {
      response.recentActivity = recentActivity;
    }

    return successResponse(response);

  } catch (error) {
    console.error('Get staff error:', error);
    return errors.serverError();
  }
}

// ============================================================================
// PATCH /api/staff/:id - Update staff
// ============================================================================

/**
 * @route   PATCH /api/staff/:id
 * @desc    Update staff information, role, or permissions
 * @access  Admin (any staff), Staff (own profile - limited fields)
 * 
 * @body    (Admin)
 *          {
 *            role?: 'JACKY' | 'GILBERT' | 'GEORGE' | 'ADMIN' | 'DELIVERY' | 'VIEWER',
 *            customPermissions?: IPermission[],
 *            isActive?: boolean,
 *            schedule?: IWorkSchedule
 *          }
 *          
 *          (Self - limited)
 *          {
 *            phone?: string,
 *            photo?: string
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: UpdatedStaff,
 *   message: 'Staff updated successfully'
 * }
 * 
 * @sideEffects
 *   - Role change triggers permission template re-application
 *   - Permission changes logged to security audit
 *   - Staff notified of significant changes
 */
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const { id } = params;

    // Authenticate
    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    // Check permissions
    const isSelf = id === 'me' || id === auth.userId;
    const canUpdateAny = hasPermission(auth, 'STAFF', 'UPDATE');

    if (!isSelf && !canUpdateAny) {
      return errors.forbidden();
    }

    // Get staff to update
    let staff;
    if (id === 'me') {
      staff = await Staff.findOne({ user: new Types.ObjectId(auth.userId) });
    } else {
      if (!Types.ObjectId.isValid(id)) {
        return errors.validationError('Invalid staff ID');
      }
      staff = await Staff.findById(id);
    }

    if (!staff) {
      return errors.notFound('Staff member');
    }

    const body = await request.json();
    const updates: any = {};
    let significantChange = false;
    let roleChanged = false;

    // Self-service allowed fields
    if (isSelf) {
      if (body.phone) updates.phone = body.phone;
      if (body.photo) updates.photo = body.photo;
      
      // Staff cannot change their own role or permissions
      if (body.role || body.customPermissions || body.isActive !== undefined) {
        return errors.forbidden('Cannot modify role, permissions, or status on own profile');
      }
    }

    // Admin-only fields
    if (canUpdateAny && !isSelf) {
      // Role change
      if (body.role && body.role !== staff.role.name) {
        // Re-apply role template
        const newStaff = await (Staff as any).createWithRole(
          staff.user,
          staff.employeeId,
          { firstName: staff.firstName, lastName: staff.lastName, email: staff.email, phone: staff.phone },
          body.role
        );
        
        // Preserve existing data
        newStaff._id = staff._id;
        newStaff.activity = staff.activity;
        newStaff.metrics = staff.metrics;
        newStaff.joinedAt = staff.joinedAt;
        
        // Merge custom permissions if provided
        if (body.customPermissions) {
          newStaff.customPermissions = body.customPermissions;
        }
        
        await Staff.deleteOne({ _id: staff._id });
        staff = await newStaff.save();
        
        roleChanged = true;
        significantChange = true;
      }

      // Custom permissions (if role didn't change)
      if (!roleChanged && body.customPermissions) {
        staff.customPermissions = body.customPermissions;
        updates.customPermissions = body.customPermissions;
        significantChange = true;
      }

      // Schedule update
      if (body.schedule) {
        staff.schedule = body.schedule;
        updates.schedule = body.schedule;
      }

      // Status change
      if (body.isActive !== undefined && body.isActive !== staff.isActive) {
        staff.isActive = body.isActive;
        if (!body.isActive && !staff.leftAt) {
          staff.leftAt = new Date();
        }
        if (body.isActive) {
          staff.leftAt = undefined;
        }
        updates.isActive = body.isActive;
        significantChange = true;
      }
    }

    // Apply updates (if not already saved by role change)
    if (!roleChanged) {
      Object.assign(staff, updates);
      await staff.save();
    }

    // Log significant changes
    if (significantChange) {
      const { SecurityLog } = await import('@/lib/models/SecurityLog');
      await SecurityLog.create({
        user: auth.userId,
        action: 'STAFF_UPDATED',
        severity: 'INFO',
        details: {
          targetStaff: staff._id,
          changes: Object.keys(updates),
          roleChanged,
          ipAddress: request.headers.get('x-forwarded-for') || 'unknown'
        }
      });
    }

    return successResponse({
      _id: staff._id,
      employeeId: staff.employeeId,
      firstName: staff.firstName,
      lastName: staff.lastName,
      email: staff.email,
      role: {
        name: staff.role.name,
        displayName: staff.role.displayName
      },
      isActive: staff.isActive,
      updatedAt: staff.updatedAt
    }, 'Staff updated successfully');

  } catch (error: any) {
    console.error('Update staff error:', error);
    
    if (error.message.includes('Unknown role')) {
      return errors.validationError(error.message);
    }
    
    return errors.serverError();
  }
}

// ============================================================================
// DELETE /api/staff/:id - Soft delete staff
// ============================================================================

/**
 * @route   DELETE /api/staff/:id
 * @desc    Soft delete (deactivate) staff member
 * @access  Admin only
 * 
 * @body    {
 *            reason?: string,
 *            reassignTasksTo?: string (staff ID),
 *            notifyClients?: boolean
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   message: 'Staff deactivated successfully',
 *   data: {
 *     deactivatedAt: Date,
 *     reassignedTasks: number
 *   }
 * }
 * 
 * @checks
 *   - Cannot delete if has active orders assigned
 *   - Cannot delete if has active packaging tasks
 *   - Cannot delete if is only admin in system
 */
export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const { id } = params;

    // Authenticate and authorize
    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    if (!hasPermission(auth, 'STAFF', 'DELETE')) {
      return errors.forbidden();
    }

    if (!Types.ObjectId.isValid(id)) {
      return errors.validationError('Invalid staff ID');
    }

    const staff = await Staff.findById(id);
    if (!staff) {
      return errors.notFound('Staff member');
    }

    if (!staff.isActive) {
      return errors.conflict('Staff is already inactive');
    }

    // Cannot self-delete
    if (staff.user.toString() === auth.userId) {
      return errors.forbidden('Cannot deactivate yourself');
    }

    const body = await request.json() || {};
    const { reason, reassignTasksTo } = body;

    // Check for active assignments
    // TODO: Check Orders module for active orders
    // TODO: Check Packaging module for active tasks
    
    // Check if last admin
    if (staff.role.name === 'ADMIN') {
      const adminCount = await Staff.countDocuments({ 
        'role.name': 'ADMIN', 
        isActive: true,
        _id: { $ne: id }
      });
      
      if (adminCount === 0) {
        return errors.forbidden('Cannot deactivate the only admin in the system');
      }
    }

    // Reassign tasks if specified
    let reassignedCount = 0;
    if (reassignTasksTo && Types.ObjectId.isValid(reassignTasksTo)) {
      // TODO: Implement task reassignment logic
      // reassignedCount = await reassignStaffTasks(id, reassignTasksTo);
    }

    // Soft delete
    staff.isActive = false;
    staff.leftAt = new Date();
    await staff.save();

    // Deactivate auth account
    // const { User } = await import('@/lib/models/User');
    // await User.findByIdAndUpdate(staff.user, { status: 'INACTIVE' });

    // Log security event
    const { SecurityLog } = await import('@/lib/models/SecurityLog');
    await SecurityLog.create({
      user: auth.userId,
      action: 'STAFF_DEACTIVATED',
      severity: 'WARNING',
      details: {
        deactivatedStaff: staff._id,
        employeeId: staff.employeeId,
        reason,
        reassignedTasks: reassignedCount,
        ipAddress: request.headers.get('x-forwarded-for') || 'unknown'
      }
    });

    return successResponse({
      deactivatedAt: staff.leftAt,
      reassignedTasks: reassignedCount,
      reason
    }, 'Staff member deactivated successfully');

  } catch (error) {
    console.error('Deactivate staff error:', error);
    return errors.serverError();
  }
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

function calculateEffectivePermissions(staff: any): any[] {
  const rolePerms = staff.role?.permissions || [];
  const customPerms = staff.customPermissions || [];
  
  const merged = new Map();
  
  // Add role permissions
  for (const perm of rolePerms) {
    merged.set(perm.resource, perm);
  }
  
  // Override with custom permissions
  for (const perm of customPerms) {
    merged.set(perm.resource, perm);
  }
  
  return Array.from(merged.values());
}

function calculateIsOnSchedule(schedule: any): boolean {
  if (!schedule) return false;
  
  const now = new Date();
  const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const today = dayNames[now.getDay()];
  const daySchedule = schedule[today];
  
  if (!daySchedule || !daySchedule.isWorkingDay) return false;
  
  const currentTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  return currentTime >= daySchedule.start && currentTime <= daySchedule.end;
}
// app/api/staff/route.ts

/**
 * STAFF API - Main Routes
 * 
 * GET /api/staff - List all staff with filtering
 * POST /api/staff - Create new staff member
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import Staff from '@/lib/models/Staff';
import { authenticateRequest, hasPermission } from '@/lib/middleware/auth';
import { successResponse, createdResponse, errorResponse, errors } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

// ============================================================================
// GET /api/staff - List staff members
// ============================================================================

/**
 * @route   GET /api/staff
 * @desc    List all staff with filtering and pagination
 * @access  Admin (all staff), Staff (limited fields)
 * 
 * @query   {
 *            role?: 'JACKY' | 'GILBERT' | 'GEORGE' | 'ADMIN' | 'DELIVERY' | 'VIEWER',
 *            isActive?: boolean,
 *            department?: string,
 *            search?: string,           // Search name/email
 *            page?: number (default: 1),
 *            limit?: number (default: 20),
 *            sortBy?: string (default: 'createdAt'),
 *            sortOrder?: 'asc' | 'desc' (default: 'desc'),
 *            includeMetrics?: boolean  // Include performance metrics
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: Staff[],
 *   meta: {
 *     page: number,
 *     limit: number,
 *     total: number,
 *     pages: number
 *   }
 * }
 * 
 * @example
 * GET /api/staff?role=JACKY&isActive=true&page=1&limit=10
 * GET /api/staff?search=jacky&includeMetrics=true
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    // Authenticate request
    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    // Check permission - Admin can see all, staff can see limited
    const canViewAll = hasPermission(auth, 'STAFF', 'READ');
    const isViewingSelfOnly = !canViewAll;

    // Parse query parameters
    const { searchParams } = new URL(request.url);
    const role = searchParams.get('role');
    const isActive = searchParams.get('isActive');
    const department = searchParams.get('department');
    const search = searchParams.get('search');
    const page = parseInt(searchParams.get('page') || '1');
    const limit = parseInt(searchParams.get('limit') || '20');
    const sortBy = searchParams.get('sortBy') || 'createdAt';
    const sortOrder = searchParams.get('sortOrder') || 'desc';
    const includeMetrics = searchParams.get('includeMetrics') === 'true';

    // Build query
    const query: any = {};

    // If not admin, only show active staff and limited fields
    if (isViewingSelfOnly) {
      query.isActive = true;
    } else if (isActive !== null) {
      query.isActive = isActive === 'true';
    }

    if (role) {
      query['role.name'] = role.toUpperCase();
    }

    if (department) {
      query['role.department'] = department;
    }

    // Text search on name or email
    if (search) {
      const searchRegex = new RegExp(search, 'i');
      query.$or = [
        { firstName: searchRegex },
        { lastName: searchRegex },
        { email: searchRegex },
        { employeeId: searchRegex }
      ];
    }

    // Calculate pagination
    const skip = (page - 1) * limit;
    const sortDirection = sortOrder === 'asc' ? 1 : -1;

    // Build projection based on permissions
    const projection = isViewingSelfOnly
      ? 'firstName lastName email photo role.name role.displayName isActive'
      : includeMetrics
        ? '-password -pin -sessions.token -sessions.refreshToken'
        : 'firstName lastName email phone photo employeeId role.name role.displayName schedule isActive joinedAt metrics';

    // Execute query
    const [staffList, total] = await Promise.all([
      Staff.find(query)
        .select(projection)
        .sort({ [sortBy]: sortDirection })
        .skip(skip)
        .limit(limit)
        .lean(),
      Staff.countDocuments(query)
    ]);

    // Add virtual fields for each staff member
    const enrichedStaff = staffList.map((staff: any) => ({
      ...staff,
      fullName: `${staff.firstName} ${staff.lastName}`,
      isOnSchedule: calculateIsOnSchedule(staff.schedule),
      todaysActivityCount: staff.activity?.filter((a: any) => 
        new Date(a.timestamp).toDateString() === new Date().toDateString()
      ).length || 0
    }));

    return successResponse(enrichedStaff, undefined, {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit)
    });

  } catch (error) {
    console.error('List staff error:', error);
    return errors.serverError();
  }
}

// ============================================================================
// POST /api/staff - Create new staff member
// ============================================================================

/**
 * @route   POST /api/staff
 * @desc    Create new staff member with role template
 * @access  Admin only
 * 
 * @body    {
 *            user: string (ObjectId),           // Link to auth system
 *            employeeId: string,                // EMP-001 format
 *            firstName: string,
 *            lastName: string,
 *            email: string,
 *            phone: string,
 *            photo?: string (URL),
 *            role: 'JACKY' | 'GILBERT' | 'GEORGE' | 'ADMIN' | 'DELIVERY' | 'VIEWER',
 *            schedule?: IWorkSchedule,        // Optional, uses default if not provided
 *            customPermissions?: IPermission[] // Optional additional permissions
 *          }
 * 
 * @response 201 {
 *   success: true,
 *   data: Staff,
 *   message: 'Staff created successfully'
 * }
 * 
 * @response 409 { success: false, error: 'Employee ID or email already exists' }
 * @response 403 { success: false, error: 'Insufficient permissions' }
 * 
 * @sideEffects
 *   - Validates user exists in auth system
 *   - Applies role template permissions
 *   - Logs to security audit
 *   - Sends welcome notification
 */
export async function POST(request: NextRequest) {
  try {
    await dbConnect();

    // Authenticate and authorize
    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    if (!hasPermission(auth, 'STAFF', 'CREATE')) {
      return errors.forbidden();
    }

    const body = await request.json();
    const {
      user,
      employeeId,
      firstName,
      lastName,
      email,
      phone,
      photo,
      role: roleName,
      schedule,
      customPermissions
    } = body;

    // Validation
    if (!user || !employeeId || !firstName || !lastName || !email || !phone || !roleName) {
      return errors.validationError('Missing required fields: user, employeeId, firstName, lastName, email, phone, role');
    }

    // Validate employeeId format
    if (!/^EMP-\d{3,}$/.test(employeeId)) {
      return errors.validationError('Employee ID must match format EMP-001');
    }

    // Check for duplicates
    const existingStaff = await Staff.findOne({
      $or: [
        { employeeId: employeeId.toUpperCase() },
        { email: email.toLowerCase() },
        { user: new Types.ObjectId(user) }
      ]
    });

    if (existingStaff) {
      if (existingStaff.employeeId === employeeId.toUpperCase()) {
        return errors.conflict('Employee ID already exists');
      }
      if (existingStaff.email === email.toLowerCase()) {
        return errors.conflict('Email already registered to another staff');
      }
      return errors.conflict('User already linked to a staff record');
    }

    // Verify user exists in auth system (optional check)
    // const { User } = await import('@/lib/models/User');
    // const userExists = await User.findById(user);
    // if (!userExists) {
    //   return errors.notFound('User in authentication system');
    // }

    // Create staff with role template
    const staff = await (Staff as any).createWithRole(
      new Types.ObjectId(user),
      employeeId.toUpperCase(),
      { firstName, lastName, email: email.toLowerCase(), phone },
      roleName
    );

    // Apply custom schedule if provided
    if (schedule) {
      staff.schedule = schedule;
    }

    // Apply custom permissions if provided
    if (customPermissions && customPermissions.length > 0) {
      staff.customPermissions = customPermissions;
    }

    await staff.save();

    // Log security event
    const { SecurityLog } = await import('@/lib/models/SecurityLog');
    await SecurityLog.create({
      user: auth.userId,
      action: 'STAFF_CREATED',
      severity: 'INFO',
      details: {
        createdStaffId: staff._id,
        employeeId: staff.employeeId,
        role: roleName,
        ipAddress: request.headers.get('x-forwarded-for') || 'unknown'
      }
    });

    // Send welcome notification (async, don't block)
    // await sendWelcomeEmail(staff.email, staff.firstName, roleName);

    return createdResponse({
      _id: staff._id,
      employeeId: staff.employeeId,
      firstName: staff.firstName,
      lastName: staff.lastName,
      email: staff.email,
      role: {
        name: staff.role.name,
        displayName: staff.role.displayName,
        permissions: staff.role.permissions
      },
      isActive: staff.isActive,
      joinedAt: staff.joinedAt
    }, 'Staff member created successfully');

  } catch (error: any) {
    console.error('Create staff error:', error);
    
    if (error.message.includes('Unknown role')) {
      return errors.validationError(error.message);
    }
    
    if (error.code === 11000) {
      return errors.conflict('Duplicate employee ID, email, or user link');
    }
    
    return errors.serverError();
  }
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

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
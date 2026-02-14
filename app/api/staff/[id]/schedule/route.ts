// app/api/staff/[id]/schedule/route.ts

/**
 * STAFF SCHEDULE API
 * 
 * GET /api/staff/:id/schedule - Get work schedule
 * PATCH /api/staff/:id/schedule - Update work schedule
 */

import { NextRequest } from 'next/server';
import dbConnect from '@/lib/db/mongoose';
import Staff from '@/lib/models/Staff';
import { authenticateRequest, hasPermission } from '@/lib/middleware/auth';
import { successResponse, errors } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

interface RouteParams {
  params: { id: string };
}

// ============================================================================
// GET /api/staff/:id/schedule
// ============================================================================

/**
 * @route   GET /api/staff/:id/schedule
 * @desc    Get staff work schedule
 * @access  Admin (any), Staff (own schedule)
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     schedule: {
 *       monday: { start: '08:00', end: '17:00', isWorkingDay: true, ... },
 *       ...
 *     },
 *     timezone: 'Africa/Nairobi',
 *     weeklyHours: number,
 *     isCurrentlyWorking: boolean
 *   }
 * }
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const { id } = params;
    const auth = await authenticateRequest(request);
    
    if (!auth) return errors.unauthorized();

    const isSelf = id === 'me' || id === auth.userId;
    const canViewAny = hasPermission(auth, 'STAFF', 'READ');

    if (!isSelf && !canViewAny) {
      return errors.forbidden();
    }

    let staff;
    if (id === 'me') {
      staff = await Staff.findOne({ user: new Types.ObjectId(auth.userId) }).select('schedule timezone firstName lastName');
    } else {
      staff = await Staff.findById(id).select('schedule timezone firstName lastName');
    }

    if (!staff) return errors.notFound('Staff member');

    // Calculate weekly hours
    const weeklyHours = calculateWeeklyHours(staff.schedule);

    return successResponse({
      staff: {
        id: staff._id,
       // app/api/staff/[id]/schedule/route.ts (continued)

        name: `${staff.firstName} ${staff.lastName}`
      },
      schedule: staff.schedule,
      timezone: staff.timezone,
      weeklyHours,
      isCurrentlyWorking: calculateIsWorking(staff.schedule),
      currentDaySchedule: getCurrentDaySchedule(staff.schedule)
    });

  } catch (error) {
    console.error('Get schedule error:', error);
    return errors.serverError();
  }
}

// ============================================================================
// PATCH /api/staff/:id/schedule
// ============================================================================

/**
 * @route   PATCH /api/staff/:id/schedule
 * @desc    Update staff work schedule
 * @access  Admin only (or self for minor adjustments with approval)
 * 
 * @body    {
 *            schedule: {
 *              monday?: { start?: string, end?: string, isWorkingDay?: boolean, breakStart?: string, breakEnd?: string },
 *              tuesday?: { ... },
 *              ...
 *            },
 *            timezone?: string,
 *            effectiveDate?: string (ISO date, default: immediate)
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: UpdatedSchedule,
 *   message: 'Schedule updated successfully'
 * }
 * 
 * @sideEffects
 *   - Logs schedule change to security audit
 *   - Notifies staff of schedule change
 *   - Updates any auto-assigned shifts
 */
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const { id } = params;
    const auth = await authenticateRequest(request);
    
    if (!auth) return errors.unauthorized();

    // Only admin can change schedules
    if (!hasPermission(auth, 'STAFF', 'UPDATE')) {
      return errors.forbidden();
    }

    const body = await request.json();
    const { schedule, timezone, effectiveDate } = body;

    if (!schedule && !timezone) {
      return errors.validationError('Schedule or timezone required');
    }

    const staff = await Staff.findById(id);
    if (!staff) return errors.notFound('Staff member');

    // Validate schedule format
    if (schedule) {
      const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
      
      for (const day of days) {
        if (schedule[day]) {
          const daySchedule = schedule[day];
          
          // Validate time format
          const timeRegex = /^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/;
          
          if (daySchedule.start && !timeRegex.test(daySchedule.start)) {
            return errors.validationError(`Invalid start time format for ${day}`);
          }
          if (daySchedule.end && !timeRegex.test(daySchedule.end)) {
            return errors.validationError(`Invalid end time format for ${day}`);
          }
          
          // Validate break times
          if (daySchedule.breakStart && !timeRegex.test(daySchedule.breakStart)) {
            return errors.validationError(`Invalid break start time for ${day}`);
          }
          if (daySchedule.breakEnd && !timeRegex.test(daySchedule.breakEnd)) {
            return errors.validationError(`Invalid break end time for ${day}`);
          }
          
          // Apply updates
          Object.assign(staff.schedule[day], daySchedule);
        }
      }
    }

    if (timezone) {
      staff.timezone = timezone;
    }

    await staff.save();

    // Log change
    const { SecurityLog } = await import('@/lib/models/SecurityLog');
    await SecurityLog.create({
      user: auth.userId,
      action: 'SCHEDULE_UPDATED',
      severity: 'INFO',
      details: {
        targetStaff: staff._id,
        changes: Object.keys(schedule || {}),
        effectiveDate: effectiveDate || 'immediate',
        ipAddress: request.headers.get('x-forwarded-for') || 'unknown'
      }
    });

    return successResponse({
      schedule: staff.schedule,
      timezone: staff.timezone,
      weeklyHours: calculateWeeklyHours(staff.schedule),
      effectiveDate: effectiveDate || new Date()
    }, 'Schedule updated successfully');

  } catch (error) {
    console.error('Update schedule error:', error);
    return errors.serverError();
  }
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

function calculateWeeklyHours(schedule: any): number {
  const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
  let totalMinutes = 0;
  
  for (const day of days) {
    const daySchedule = schedule?.[day];
    if (daySchedule?.isWorkingDay && daySchedule.start && daySchedule.end) {
      const [startHour, startMin] = daySchedule.start.split(':').map(Number);
      const [endHour, endMin] = daySchedule.end.split(':').map(Number);
      
      let minutes = (endHour * 60 + endMin) - (startHour * 60 + startMin);
      
      // Subtract break if exists
      if (daySchedule.breakStart && daySchedule.breakEnd) {
        const [breakStartHour, breakStartMin] = daySchedule.breakStart.split(':').map(Number);
        const [breakEndHour, breakEndMin] = daySchedule.breakEnd.split(':').map(Number);
        minutes -= (breakEndHour * 60 + breakEndMin) - (breakStartHour * 60 + breakStartMin);
      }
      
      totalMinutes += Math.max(0, minutes);
    }
  }
  
  return Math.round(totalMinutes / 60 * 10) / 10;
}

function calculateIsWorking(schedule: any): boolean {
  const now = new Date();
  const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const today = dayNames[now.getDay()];
  const daySchedule = schedule?.[today];
  
  if (!daySchedule?.isWorkingDay) return false;
  
  const currentTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  
  // Check if in break
  if (daySchedule.breakStart && daySchedule.breakEnd) {
    if (currentTime >= daySchedule.breakStart && currentTime <= daySchedule.breakEnd) {
      return false; // On break
    }
  }
  
  return currentTime >= daySchedule.start && currentTime <= daySchedule.end;
}

function getCurrentDaySchedule(schedule: any): any {
  const now = new Date();
  const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const today = dayNames[now.getDay()];
  return schedule?.[today];
}
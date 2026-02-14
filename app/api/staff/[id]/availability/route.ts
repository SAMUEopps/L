// app/api/staff/[id]/availability/route.ts

/**
 * STAFF AVAILABILITY API
 * 
 * GET /api/staff/:id/availability - Check if staff is available at specific time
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

/**
 * @route   GET /api/staff/:id/availability
 * @desc    Check staff availability for specific date/time
 * @access  Admin, Staff (self), or System (for scheduling)
 * 
 * @query   {
 *            date?: string (ISO date, default: today),
 *            time?: string (HH:MM, default: now),
 *            duration?: number (minutes, default: 30),
 *            checkType?: 'work' | 'meeting' | 'task' (default: 'work')
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     available: boolean,
 *     status: 'working' | 'break' | 'off-duty' | 'leave' | 'busy',
 *     schedule: {
 *       isWorkingDay: boolean,
 *       shiftStart: string,
 *       shiftEnd: string,
 *       lunchBreak: string
 *     },
 *     currentTask?: {
 *       type: string,
 *       description: string,
 *       startedAt: Date,
 *       estimatedEnd: Date
 *     },
 *     nextAvailableSlot?: string (ISO datetime),
 *     workloadToday: {
 *       tasksAssigned: number,
 *       tasksCompleted: number,
 *       currentQueue: number
 *     },
 *     conflicts?: [
 *       {
 *         type: 'meeting' | 'task' | 'leave',
 *         start: Date,
 *         end: Date,
 *         description: string
 *       }
 *     ]
 *   }
 * }
 * 
 * @example
 * GET /api/staff/507f1f77bcf86cd799439101/availability?date=2024-01-25&time=14:00&duration=60
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const { id } = params;
    const auth = await authenticateRequest(request);
    
    if (!auth) return errors.unauthorized();

    const isSelf = id === 'me' || id === auth.userId;
    const canCheckAny = hasPermission(auth, 'STAFF', 'READ');

    if (!isSelf && !canCheckAny) {
      return errors.forbidden();
    }

    // Get staff
    let staff;
    if (id === 'me') {
      staff = await Staff.findOne({ user: new Types.ObjectId(auth.userId) });
    } else {
      staff = await Staff.findById(id);
    }

    if (!staff) return errors.notFound('Staff member');

    // Parse query parameters
    const { searchParams } = new URL(request.url);
    const checkDate = searchParams.get('date') 
      ? new Date(searchParams.get('date')!)
      : new Date();
    const checkTime = searchParams.get('time') || formatTime(new Date());
    const duration = parseInt(searchParams.get('duration') || '30');
    const checkType = searchParams.get('checkType') || 'work';

    // Get day schedule
    const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const dayName = dayNames[checkDate.getDay()];
    const daySchedule = staff.schedule[dayName as keyof typeof staff.schedule];

    // Check if working day
    if (!daySchedule?.isWorkingDay) {
      return successResponse({
        available: false,
        status: 'off-duty',
        schedule: null,
        reason: 'Not a working day',
        nextAvailableSlot: findNextWorkingDay(staff.schedule, checkDate)
      });
    }

    // Check if within working hours
    const timeMinutes = timeToMinutes(checkTime);
    const startMinutes = timeToMinutes(daySchedule.start);
    const endMinutes = timeToMinutes(daySchedule.end);

    // Check lunch break
    let isLunchBreak = false;
    if (daySchedule.breakStart && daySchedule.breakEnd) {
      const breakStart = timeToMinutes(daySchedule.breakStart);
      const breakEnd = timeToMinutes(daySchedule.breakEnd);
      isLunchBreak = timeMinutes >= breakStart && timeMinutes < breakEnd;
    }

    // Determine status
    let status: string;
    if (timeMinutes < startMinutes || timeMinutes >= endMinutes) {
      status = 'off-duty';
    } else if (isLunchBreak) {
      status = 'break';
    } else {
      status = 'working';
    }

    // Check current workload from recent activity
    const todayActivity = staff.activity?.filter((a: any) => 
      new Date(a.timestamp).toDateString() === checkDate.toDateString()
    ) || [];

    const workload = {
      tasksAssigned: estimateTasksAssigned(staff, todayActivity),
      tasksCompleted: todayActivity.filter((a: any) => 
        ['ORDER_PROCESSED', 'INVOICE_ISSUED', 'PACKAGE_COMPLETED'].includes(a.action)
      ).length,
      currentQueue: todayActivity.filter((a: any) => 
        a.action === 'ORDER_CREATED' && !todayActivity.some((b: any) => 
          b.targetId?.toString() === a.targetId?.toString() && 
          ['ORDER_PROCESSED', 'ORDER_CANCELLED'].includes(b.action)
        )
      ).length
    };

    // Check for conflicts (simplified - would integrate with calendar system)
    const conflicts = findConflicts(staff, checkDate, checkTime, duration);

    // Determine availability
    const isAvailable = status === 'working' && 
                       !isLunchBreak && 
                       conflicts.length === 0 &&
                       workload.currentQueue < 10; // Max queue size

    const response: any = {
      available: isAvailable,
      status,
      schedule: {
        isWorkingDay: true,
        shiftStart: daySchedule.start,
        shiftEnd: daySchedule.end,
        lunchBreak: daySchedule.breakStart && daySchedule.breakEnd
          ? `${daySchedule.breakStart}-${daySchedule.breakEnd}`
          : null
      },
      workloadToday: workload,
      checkTime: `${checkDate.toISOString().split('T')[0]}T${checkTime}`
    };

    // Add current task if busy
    const currentTask = findCurrentTask(staff, todayActivity);
    if (currentTask) {
      response.currentTask = currentTask;
    }

    // Add next available slot if not available
    if (!isAvailable) {
      response.nextAvailableSlot = findNextAvailableSlot(
        staff, 
        daySchedule, 
        checkDate, 
        checkTime, 
        duration,
        conflicts
      );
    }

    if (conflicts.length > 0) {
      response.conflicts = conflicts;
    }

    return successResponse(response);

  } catch (error) {
    console.error('Check availability error:', error);
    return errors.serverError();
  }
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

function formatTime(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function timeToMinutes(time: string): number {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

function minutesToTime(minutes: number): string {
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
}

function findNextWorkingDay(schedule: any, fromDate: Date): string {
  const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  let checkDate = new Date(fromDate);
  checkDate.setDate(checkDate.getDate() + 1);
  
  // Check next 7 days
  for (let i = 0; i < 7; i++) {
    const dayName = dayNames[checkDate.getDay()];
    const daySchedule = schedule[dayName];
    
    if (daySchedule?.isWorkingDay) {
      return `${checkDate.toISOString().split('T')[0]}T${daySchedule.start}`;
    }
    checkDate.setDate(checkDate.getDate() + 1);
  }
  
  return 'No working days found in next week';
}

function estimateTasksAssigned(staff: any, todayActivity: any[]): number {
  // Estimate based on role and activity patterns
  const baseLoad = {
    'JACKY': 15,
    'GILBERT': 10,
    'GEORGE': 12,
    'ADMIN': 20
  }[staff.role.name] || 10;

  const created = todayActivity.filter((a: any) => a.action === 'ORDER_CREATED').length;
  return Math.max(baseLoad, created);
}

function findConflicts(staff: any, date: Date, time: string, duration: number): any[] {
  // Simplified - would check against meetings, leaves, tasks in real implementation
  const conflicts = [];
  
  // Check recent activity for ongoing tasks
  const recentActivity = staff.activity?.filter((a: any) => {
    const actDate = new Date(a.timestamp);
    return actDate.toDateString() === date.toDateString();
  }) || [];

  // Find tasks that might conflict
  for (const activity of recentActivity) {
    if (activity.duration && activity.timestamp) {
      const actStart = new Date(activity.timestamp);
      const actEnd = new Date(actStart.getTime() + activity.duration * 1000);
      
      const checkStart = new Date(`${date.toISOString().split('T')[0]}T${time}`);
      const checkEnd = new Date(checkStart.getTime() + duration * 60000);
      
      // Overlap check
      if (actStart < checkEnd && actEnd > checkStart) {
        conflicts.push({
          type: 'task',
          start: actStart,
          end: actEnd,
          description: activity.action
        });
      }
    }
  }

  return conflicts;
}

function findCurrentTask(staff: any, todayActivity: any[]): any | null {
  // Find most recent incomplete task
  const recentTasks = todayActivity
    .filter((a: any) => ['ORDER_CREATED', 'ORDER_PACKING'].includes(a.action))
    .sort((a: any, b: any) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

  if (recentTasks.length === 0) return null;

  const latest = recentTasks[0];
  const startTime = new Date(latest.timestamp);
  const estimatedDuration = 30; // minutes
  const estimatedEnd = new Date(startTime.getTime() + estimatedDuration * 60000);

  // If still within estimated time
  if (estimatedEnd > new Date()) {
    return {
      type: latest.action,
      description: latest.targetNumber || latest.action,
      startedAt: startTime,
      estimatedEnd: estimatedEnd
    };
  }

  return null;
}

function findNextAvailableSlot(
  staff: any, 
  daySchedule: any, 
  date: Date, 
  afterTime: string, 
  duration: number,
  conflicts: any[]
): string | null {
  const startMinutes = timeToMinutes(daySchedule.start);
  const endMinutes = timeToMinutes(daySchedule.end);
  let checkMinutes = Math.max(timeToMinutes(afterTime), startMinutes);
  
  // Skip lunch break
  let breakStart = 0, breakEnd = 0;
  if (daySchedule.breakStart && daySchedule.breakEnd) {
    breakStart = timeToMinutes(daySchedule.breakStart);
    breakEnd = timeToMinutes(daySchedule.breakEnd);
  }

  // Check every 15 minutes
  while (checkMinutes + duration <= endMinutes) {
    // Skip if in break
    if (checkMinutes >= breakStart && checkMinutes < breakEnd) {
      checkMinutes = breakEnd;
      continue;
    }

    const checkTime = minutesToTime(checkMinutes);
    const checkDateTime = new Date(`${date.toISOString().split('T')[0]}T${checkTime}`);
    
    // Check conflicts
    const hasConflict = conflicts.some(c => {
      const conflictStart = new Date(c.start);
      const conflictEnd = new Date(c.end);
      const slotEnd = new Date(checkDateTime.getTime() + duration * 60000);
      return conflictStart < slotEnd && conflictEnd > checkDateTime;
    });

    if (!hasConflict) {
      return checkDateTime.toISOString();
    }

    checkMinutes += 15;
  }

  return null;
}
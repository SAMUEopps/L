// app/api/packaging/stations/[stationId]/route.ts

/**
 * SINGLE PACKING STATION API
 * 
 * GET /api/packaging/stations/:stationId - Get station details
 * PUT /api/packaging/stations/:stationId - Update station
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { PackingStation } from '@/lib/models/PackagingFlow';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

// ============================================================================
// GET /api/packaging/stations/:stationId
// ============================================================================

/**
 * @route   GET /api/packaging/stations/:stationId
 * @desc    Get single packing station details
 * @access  Packing staff, Supervisors, Admin
 */
export async function GET(
  request: NextRequest,
  { params }: { params: { stationId: string } }
) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const station = await PackingStation.findOne({ stationId: params.stationId })
      .populate('assignedStaff', 'firstName lastName role')
      .populate('currentTask', 'taskId order priority deadline overallStatus')
      .populate({
        path: 'queue',
        populate: { path: 'order', select: 'orderNumber client total' }
      });

    if (!station) {
      return errorResponse('Station not found', 404);
    }

    // Get today's performance
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    return successResponse({
      station,
      performance: {
        tasksCompletedToday: station.tasksCompletedToday,
        averageTaskTime: station.averageTaskTimeMinutes,
        currentUtilization: station.currentTask ? 100 : 0
      }
    });

  } catch (error: any) {
    console.error('Error fetching station:', error);
    return errorResponse(error.message || 'Failed to fetch station', 500);
  }
}

// ============================================================================
// PUT /api/packaging/stations/:stationId
// ============================================================================

/**
 * @route   PUT /api/packaging/stations/:stationId
 * @desc    Update packing station (equipment status, assignments, etc.)
 * @access  Admin, Supervisors
 * 
 * @body    {
 *            isActive?: boolean,
 *            equipment?: Array<{
 *              deviceId: string,
 *              isOperational: boolean,
 *              lastCalibrated?: Date
 *            }>,
 *            assignedStaff?: string[], // ObjectIds
 *            capacity?: number
 *          }
 */
export async function PUT(
  request: NextRequest,
  { params }: { params: { stationId: string } }
) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    if (!['admin', 'supervisor', 'manager'].includes(session.user.role)) {
      return errorResponse('Only supervisors can update stations', 403);
    }

    const station = await PackingStation.findOne({ stationId: params.stationId });
    if (!station) {
      return errorResponse('Station not found', 404);
    }

    const body = await request.json();
    const updates: any = {};

    // Update equipment status
    if (body.equipment) {
      for (const equipUpdate of body.equipment) {
        const equip = station.equipment.find((e: any) => e.deviceId === equipUpdate.deviceId);
        if (equip) {
          equip.isOperational = equipUpdate.isOperational;
          if (equipUpdate.lastCalibrated) equip.lastCalibrated = new Date(equipUpdate.lastCalibrated);
        }
      }
      updates.equipment = station.equipment;
    }

    // Update assigned staff
    if (body.assignedStaff) {
      updates.assignedStaff = body.assignedStaff.map((id: string) => new Types.ObjectId(id));
    }

    // Update other fields
    if (body.isActive !== undefined) updates.isActive = body.isActive;
    if (body.capacity) updates.capacity = body.capacity;
    if (body.name) updates.name = body.name;
    if (body.location) updates.location = body.location;

    const updatedStation = await PackingStation.findOneAndUpdate(
      { stationId: params.stationId },
      updates,
      { new: true, runValidators: true }
    ).populate('assignedStaff', 'firstName lastName');

    return successResponse({
      station: updatedStation,
      message: 'Station updated successfully'
    });

  } catch (error: any) {
    console.error('Error updating station:', error);
    return errorResponse(error.message || 'Failed to update station', 500);
  }
}
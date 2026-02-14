// app/api/packaging/stations/[stationId]/assign/route.ts

/**
 * ASSIGN STAFF TO STATION API
 * 
 * POST /api/packaging/stations/:stationId/assign
 * Assign packing staff to a station
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { PackingStation } from '@/lib/models/PackagingFlow';
import { successResponse, errorResponse } from '@/lib/utils/api-response';
import { Types } from 'mongoose';

/**
 * @route   POST /api/packaging/stations/:stationId/assign
 * @desc    Assign staff to packing station
 * @access  Supervisors, Admin
 * 
 * @body    {
 *            staffIds: string[],  // Array of staff ObjectIds
 *            shiftStart?: string,  // ISO date
 *            shiftEnd?: string     // ISO date
 *          }
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     station: IPackingStation,
 *     assignedStaff: Array<{ id, name, role }>
 *   }
 * }
 */
export async function POST(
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
      return errorResponse('Only supervisors can assign staff', 403);
    }

    const station = await PackingStation.findOne({ stationId: params.stationId });
    if (!station) {
      return errorResponse('Station not found', 404);
    }

    const body = await request.json();

    if (!body.staffIds || !Array.isArray(body.staffIds) || body.staffIds.length === 0) {
      return errorResponse('staffIds array is required', 400);
    }

    // Validate station capacity
    if (body.staffIds.length > station.capacity) {
      return errorResponse(
        `Station capacity is ${station.capacity}, cannot assign ${body.staffIds.length} staff`,
        400
      );
    }

    // Convert to ObjectIds and assign
    station.assignedStaff = body.staffIds.map((id: string) => new Types.ObjectId(id));
    await station.save();

    // Populate for response
    const populatedStation = await PackingStation.findOne({ stationId: params.stationId })
      .populate('assignedStaff', 'firstName lastName role');

    // Log assignment
    console.log(`[Station] ${params.stationId} assigned to ${body.staffIds.length} staff`);

    return successResponse({
      station: populatedStation,
      assignedStaff: populatedStation?.assignedStaff.map((s: any) => ({
        id: s._id,
        name: `${s.firstName} ${s.lastName}`,
        role: s.role?.name || s.role
      })),
      message: `Staff assigned to ${params.stationId}`
    });

  } catch (error: any) {
    console.error('Error assigning staff:', error);
    return errorResponse(error.message || 'Failed to assign staff', 500);
  }
}
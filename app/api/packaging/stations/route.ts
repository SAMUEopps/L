// app/api/packaging/stations/route.ts

/**
 * PACKING STATIONS API
 * 
 * GET /api/packaging/stations - List all packing stations
 */

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { PackingStation } from '@/lib/models/PackagingFlow';
import { successResponse, errorResponse } from '@/lib/utils/api-response';

/**
 * @route   GET /api/packaging/stations
 * @desc    Get all packing stations with status
 * @access  Packing staff, Supervisors, Admin
 * 
 * @response 200 {
 *   success: true,
 *   data: {
 *     stations: IPackingStation[],
 *     summary: {
 *       total: number,
 *       active: number,
 *       busy: number,
 *       available: number
 *     }
 *   }
 * }
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const stations = await PackingStation.find()
      .populate('assignedStaff', 'firstName lastName')
      .populate('currentTask', 'taskId order priority')
      .populate('queue', 'taskId priority deadline')
      .sort({ stationId: 1 })
      .lean();

    // Calculate summary
    const summary = {
      total: stations.length,
      active: stations.filter((s: any) => s.isActive).length,
      operational: stations.filter((s: any) => 
        s.equipment.every((e: any) => e.isOperational)
      ).length,
      busy: stations.filter((s: any) => s.currentTask).length,
      available: stations.filter((s: any) => 
        s.isActive && !s.currentTask && 
        s.equipment.every((e: any) => e.isOperational)
      ).length
    };

    // Add computed status
    const formattedStations = stations.map((station: any) => ({
      ...station,
      status: getStationStatus(station),
      nextAvailable: station.currentTask ? estimateAvailability(station) : 'Now',
      equipmentStatus: checkEquipmentStatus(station.equipment)
    }));

    return successResponse({
      stations: formattedStations,
      summary
    });

  } catch (error: any) {
    console.error('Error fetching stations:', error);
    return errorResponse(error.message || 'Failed to fetch stations', 500);
  }
}

function getStationStatus(station: any): 'AVAILABLE' | 'BUSY' | 'MAINTENANCE' | 'OFFLINE' {
  if (!station.isActive) return 'OFFLINE';
  if (station.equipment.some((e: any) => !e.isOperational)) return 'MAINTENANCE';
  if (station.currentTask) return 'BUSY';
  return 'AVAILABLE';
}

function checkEquipmentStatus(equipment: any[]): { operational: number; total: number; issues: string[] } {
  const operational = equipment.filter(e => e.isOperational).length;
  const issues = equipment
    .filter(e => !e.isOperational)
    .map(e => `${e.type} (${e.deviceId})`);
  
  return { operational, total: equipment.length, issues };
}

function estimateAvailability(station: any): string {
  // Would calculate based on current task complexity
  return '~30 mins';
}
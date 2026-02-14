// app/api/staff/[id]/permissions/route.ts

/**
 * STAFF PERMISSIONS CHECK API
 * 
 * POST /api/staff/:id/permissions - Check if staff can perform action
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
 * @route   POST /api/staff/:id/permissions
 * @desc    Check if staff has permission for specific action with context
 * @access  System (internal), Admin, or Self
 * 
 * @body    {
 *            resource: 'ORDER' | 'INVOICE' | 'PRICE' | etc.,
 *            action: 'CREATE' | 'READ' | 'UPDATE' | 'DELETE' | 'APPROVE',
 *            context?: {
 *              orderValue?: number,      // For value-based checks
 *              isOwnWork?: boolean,      // For separation of duties
 *              currentStatus?: string    // Document status check
 *            }
 *          }
 * 
 * @response 200 (Allowed)
 *          {
 *            success: true,
 *            data: {
 *              allowed: true,
 *              conditionsApplied: {
 *                maxOrderValue: 50000,
 *                canApproveOwn: false
 *              },
 *              expiresAt: "2024-01-20T11:30:00Z"
 *            }
 *          }
 * 
 * @response 200 (Denied)
 *          {
 *            success: true,
 *            data: {
 *              allowed: false,
 *              reason: "Order value exceeds your limit of KSh 50,000",
 *              requiresApproval: true,
 *              approverRoles: ["GILBERT", "ADMIN"],
 *              alternativeAction: "SUBMIT_FOR_APPROVAL",
 *              yourLimit: 50000,
 *              requestedValue: 75000
 *            }
 *          }
 * 
 * @usage
 *   // Before allowing order creation
 *   const check = await fetch('/api/staff/jacky-id/permissions', {
 *     method: 'POST',
 *     body: JSON.stringify({
 *       resource: 'ORDER',
 *       action: 'CREATE',
 *       context: { orderValue: 75000 }
 *     })
 *   });
 *   
 *   if (!check.data.allowed) {
 *     // Show approval workflow or error
 *   }
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const { id } = params;

    // Authenticate
    const auth = await authenticateRequest(request);
    if (!auth) {
      return errors.unauthorized();
    }

    // Allow self-check or admin check
    const isSelf = id === 'me' || id === auth.userId;
    const canCheckAny = hasPermission(auth, 'STAFF', 'READ');

    if (!isSelf && !canCheckAny) {
      return errors.forbidden();
    }

    // Get staff to check
    let staff;
    if (id === 'me') {
      staff = await Staff.findOne({ user: new Types.ObjectId(auth.userId) });
    } else {
      staff = await Staff.findById(id);
    }

    if (!staff) {
      return errors.notFound('Staff member');
    }

    if (!staff.isActive) {
      return successResponse({
        allowed: false,
        reason: 'Staff account is inactive'
      });
    }

    // Parse check request
    const body = await request.json();
    const { resource, action, context = {} } = body;

    if (!resource || !action) {
      return errors.validationError('Resource and action are required');
    }

    // Perform permission check using staff model method
    const hasPerm = staff.hasPermission(resource, action, {
      orderValue: context.orderValue,
      isOwnWork: context.isOwnWork
    });

    // Get applicable conditions
    const effectivePerms = calculateEffectivePermissions(staff);
    const relevantPerm = effectivePerms.find((p: any) => p.resource === resource);
    const conditions = relevantPerm?.conditions || {};

    // Build response
    if (hasPerm) {
      return successResponse({
        allowed: true,
        staffId: staff._id,
        staffName: `${staff.firstName} ${staff.lastName}`,
        role: staff.role.name,
        conditionsApplied: conditions,
        expiresAt: new Date(Date.now() + 5 * 60 * 1000) // 5 minute cache hint
      });
    }

    // Permission denied - provide helpful context
    const response: any = {
      allowed: false,
      staffId: staff._id,
      staffName: `${staff.firstName} ${staff.lastName}`,
      role: staff.role.name
    };

    // Determine specific reason
    if (context.orderValue && conditions.maxOrderValue && context.orderValue > conditions.maxOrderValue) {
      response.reason = `Order value KSh ${context.orderValue.toLocaleString()} exceeds your limit of KSh ${conditions.maxOrderValue.toLocaleString()}`;
      response.yourLimit = conditions.maxOrderValue;
      response.requestedValue = context.orderValue;
      response.requiresApproval = true;
      response.approverRoles = getApproverRolesForValue(context.orderValue);
      response.alternativeAction = 'SUBMIT_FOR_APPROVAL';
    } else if (action === 'APPROVE' && context.isOwnWork && !conditions.canApproveOwn) {
      response.reason = 'Cannot approve your own work (separation of duties)';
      response.requiresApproval = true;
      response.approverRoles = getApproverRolesForAction(resource, action);
      response.alternativeAction = 'REQUEST_MANAGER_APPROVAL';
    } else {
      response.reason = `No ${action} permission on ${resource}`;
      response.requiresApproval = false;
    }

    return successResponse(response);

  } catch (error) {
    console.error('Permission check error:', error);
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
  
  for (const perm of rolePerms) {
    merged.set(perm.resource, perm);
  }
  
  for (const perm of customPerms) {
    merged.set(perm.resource, perm);
  }
  
  return Array.from(merged.values());
}

function getApproverRolesForValue(value: number): string[] {
  if (value <= 200000) return ['GILBERT', 'ADMIN'];
  return ['ADMIN'];
}

function getApproverRolesForAction(resource: string, action: string): string[] {
  const approvers: Record<string, string[]> = {
    'ORDER': ['GILBERT', 'ADMIN'],
    'INVOICE': ['GILBERT', 'ADMIN'],
    'PRICE': ['GILBERT', 'ADMIN']
  };
  return approvers[resource] || ['ADMIN'];
}
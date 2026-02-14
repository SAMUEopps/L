// app/api/clients/[id]/route.ts

/**
 * SINGLE CLIENT API
 * 
 * GET    /api/clients/[id] - Get full client profile
 * PATCH  /api/clients/[id] - Update client profile
 * DELETE /api/clients/[id] - Soft delete/archive client
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Client } from '@/lib/models/Client';
import { Types } from 'mongoose';

const successResponse = (data: any, status = 200) => 
  NextResponse.json({ success: true, data }, { status });

const errorResponse = (message: string, status = 400, details?: any) => 
  NextResponse.json({ success: false, error: message, details }, { status });

interface RouteParams {
  params: { id: string };
}

/**
 * @route   GET /api/clients/[id]
 * @desc    Get complete client profile with all history
 * @access  Staff, Admin, Manager (own clients or any for admin)
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { id } = params;

    if (!Types.ObjectId.isValid(id)) {
      return errorResponse('Invalid client ID', 400);
    }

    const client = await Client.findById(id)
      .populate('assignedTo', 'firstName lastName email')
      .populate('createdBy', 'firstName lastName')
      .populate({
        path: 'orders',
        options: { sort: { createdAt: -1 }, limit: 10 },
        select: 'orderNumber status total createdAt'
      })
      .populate({
        path: 'documents',
        options: { sort: { issueDate: -1 }, limit: 10 },
        select: 'documentNumber documentType total status issueDate'
      });

    if (!client) {
      return errorResponse('Client not found', 404);
    }

    // Check permissions (staff can only view their assigned clients unless admin/manager)
    const isAdminOrManager = ['admin', 'manager'].includes(session.user.role);
    const isAssigned = client.assignedTo?._id?.toString() === session.user.id;
    
    if (!isAdminOrManager && !isAssigned) {
      return errorResponse('Access denied - not your assigned client', 403);
    }

    // Build comprehensive response
    const response = {
      profile: {
        _id: client._id,
        clientNumber: client.clientNumber,
        clientType: client.clientType,
        name: client.name,
        tradingName: client.tradingName,
        contactPerson: client.contactPerson,
        jobTitle: client.jobTitle,
        phones: client.phones,
        emails: client.emails,
        addresses: client.addresses.map((a: any) => ({
          ...a.toObject(),
          fullAddress: `${a.street}, ${a.city}${a.postalCode ? ', ' + a.postalCode : ''}, ${a.country}`
        })),
        category: client.category,
        industry: client.industry,
        paymentTerms: client.paymentTerms,
        taxId: client.taxId,
        taxExempt: client.taxExempt,
        tags: client.tags,
        internalNotes: client.internalNotes,
        clientNotes: client.clientNotes,
        assignedTo: client.assignedTo,
        createdBy: client.createdBy,
        createdAt: client.createdAt,
        updatedAt: client.updatedAt
      },
      
      financial: {
        account: {
          totalPurchases: client.account.totalPurchases,
          totalPaid: client.account.totalPaid,
          balanceDue: client.account.balanceDue,
          creditLimit: client.account.creditLimit,
          availableCredit: client.account.availableCredit,
          averagePaymentDays: client.account.averagePaymentDays,
          onTimePaymentRate: client.account.onTimePaymentRate,
          currentMonthPurchases: client.account.currentMonthPurchases,
          currentMonthPayments: client.account.currentMonthPayments,
          oldestUnpaidInvoice: client.account.oldestUnpaidInvoice,
          lastPaymentDate: client.account.lastPaymentDate,
          lastPaymentAmount: client.account.lastPaymentAmount
        },
        paymentHistory: client.payments.slice(-10).reverse() // Last 10 payments
      },
      
      flags: client.flags,
      flagsExplanation: generateFlagExplanations(client),
      
      stats: {
        totalOrders: client.stats.totalOrders,
        totalInvoices: client.stats.totalInvoices,
        totalQuotations: client.stats.totalQuotations,
        acceptanceRate: client.stats.acceptanceRate,
        averageOrderValue: client.stats.averageOrderValue,
        averageItemsPerOrder: client.stats.averageItemsPerOrder,
        preferredCategories: client.stats.preferredCategories,
        firstOrderDate: client.stats.firstOrderDate,
        lastOrderDate: client.stats.lastOrderDate,
        daysSinceLastOrder: client.stats.daysSinceLastOrder,
        relationshipLengthDays: client.stats.relationshipLengthDays,
        ordersPerMonth: client.stats.ordersPerMonth,
        trend: client.stats.trend
      },
      
      recentOrders: client.orders,
      recentDocuments: client.documents,
      
      recentCommunications: client.communications.slice(-20).reverse().map((c: any) => ({
        timestamp: c.timestamp,
        communicationType: c.communicationType,
        direction: c.direction,
        summary: c.summary,
        staff: c.staff,
        outcome: c.outcome,
        relatedTo: c.relatedTo,
        followUpDate: c.followUpDate
      })),
      
      canPlaceOrder: client.canPlaceOrder(client.account.creditLimit * 0.1) // Test with typical order size
    };

    return successResponse(response);

  } catch (error: any) {
    console.error('Error fetching client:', error);
    return errorResponse(error.message || 'Failed to fetch client', 500);
  }
}

/**
 * @route   PATCH /api/clients/[id]
 * @desc    Update client profile
 * @access  Admin (any), Manager (own clients), Staff (limited fields)
 */
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { id } = params;
    const body = await request.json();

    if (!Types.ObjectId.isValid(id)) {
      return errorResponse('Invalid client ID', 400);
    }

    const client = await Client.findById(id);
    if (!client) {
      return errorResponse('Client not found', 404);
    }

    // Permission check
    const isAdmin = session.user.role === 'admin';
    const isManager = session.user.role === 'manager';
    const isAssigned = client.assignedTo?.toString() === session.user.id;

    if (!isAdmin && !isManager && !isAssigned) {
      return errorResponse('Access denied', 403);
    }

    // Build update object based on permissions
    const updates: any = {};
    const auditLog: string[] = [];

    // Basic info (any staff can update if assigned)
    if (body.contactPerson !== undefined) {
      updates.contactPerson = body.contactPerson.trim();
      auditLog.push(`Contact person changed to ${updates.contactPerson}`);
    }

    if (body.jobTitle !== undefined) updates.jobTitle = body.jobTitle.trim();
    if (body.internalNotes !== undefined) updates.internalNotes = body.internalNotes;

    // Phones update with merge logic
    if (body.phones !== undefined) {
      // Merge by _id if provided, otherwise add new
      const currentPhones = client.phones;
      const newPhones = body.phones.map((p: any) => ({
        ...p,
        number: normalizePhone(p.number),
        lastVerifiedAt: p.isVerified ? new Date() : p.lastVerifiedAt
      }));
      updates.phones = newPhones;
      auditLog.push('Phone numbers updated');
    }

    // Addresses update with merge logic
    if (body.addresses !== undefined) {
      const processedAddresses = body.addresses.map((a: any) => ({
        ...a,
        active: a.active !== undefined ? a.active : true,
        addedAt: a._id ? undefined : new Date()
      }));
      updates.addresses = processedAddresses;
      auditLog.push('Addresses updated');
    }

    // Admin/Manager only fields
    if (isAdmin || isManager) {
      if (body.category !== undefined) {
        const oldCategory = client.category;
        updates.category = body.category;
        
        // Auto-adjust payment terms and credit based on category
        if (body.category === 'RETAIL' && oldCategory !== 'RETAIL') {
          updates.paymentTerms = 0;
          updates['account.creditLimit'] = 0;
          updates['flags.requiresDeposit'] = true;
          updates['flags.autoApprove'] = false;
        } else if (body.category === 'VIP' && oldCategory !== 'VIP') {
          updates['flags.autoApprove'] = true;
          updates['flags.preferred'] = true;
        }
        
        auditLog.push(`Category changed from ${oldCategory} to ${body.category}`);
      }

      if (body.creditLimit !== undefined) {
        const oldLimit = client.account.creditLimit;
        updates['account.creditLimit'] = body.creditLimit;
        updates['account.availableCredit'] = body.creditLimit - Math.max(0, client.account.balanceDue);
        auditLog.push(`Credit limit changed from ${oldLimit} to ${body.creditLimit}`);
      }

      if (body.paymentTerms !== undefined) {
        updates.paymentTerms = body.paymentTerms;
        auditLog.push(`Payment terms changed to ${body.paymentTerms} days`);
      }

      if (body.assignedTo !== undefined) {
        updates.assignedTo = new Types.ObjectId(body.assignedTo);
        auditLog.push(`Account manager reassigned`);
      }

      if (body.taxExempt !== undefined) updates.taxExempt = body.taxExempt;
    }

    // Tags update
    if (body.tags !== undefined) {
      const currentTags = client.tags.map((t: any) => t.tag);
      const newTags = body.tags.filter((t: string) => !currentTags.includes(t));
      
      if (newTags.length > 0) {
        const tagDocs = newTags.map((tag: string) => ({
          tag,
          addedBy: new Types.ObjectId(session.user.id),
          addedAt: new Date(),
          color: getTagColor(tag)
        }));
        updates.$push = { tags: { $each: tagDocs } };
        auditLog.push(`Tags added: ${newTags.join(', ')}`);
      }
    }

    // Apply updates
    if (Object.keys(updates).length > 0) {
      updates.updatedAt = new Date();
      await Client.updateOne({ _id: id }, { $set: updates, ...updates.$push });
    }

    // Log changes
    if (auditLog.length > 0) {
      await client.logCommunication(
        'EMAIL',
        'OUTBOUND',
        `Profile updated: ${auditLog.join('; ')}`,
        new Types.ObjectId(session.user.id),
        { outcome: 'Changes saved' }
      );
    }

    // Return updated client
    const updatedClient = await Client.findById(id)
      .populate('assignedTo', 'firstName lastName');

    return successResponse({
      message: 'Client updated successfully',
      changes: auditLog,
      client: {
        _id: updatedClient._id,
        clientNumber: updatedClient.clientNumber,
        name: updatedClient.name,
        category: updatedClient.category,
        paymentTerms: updatedClient.paymentTerms,
        account: {
          creditLimit: updatedClient.account.creditLimit,
          availableCredit: updatedClient.account.availableCredit
        },
        assignedTo: updatedClient.assignedTo,
        updatedAt: updatedClient.updatedAt
      }
    });

  } catch (error: any) {
    console.error('Error updating client:', error);
    return errorResponse(error.message || 'Failed to update client', 500);
  }
}

/**
 * @route   DELETE /api/clients/[id]
 * @desc    Soft delete/archive client
 * @access  Admin only
 */
export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user || session.user.role !== 'admin') {
      return errorResponse('Admin access required', 403);
    }

    const { id } = params;

    if (!Types.ObjectId.isValid(id)) {
      return errorResponse('Invalid client ID', 400);
    }

    const client = await Client.findById(id);
    if (!client) {
      return errorResponse('Client not found', 404);
    }

    // Check business rules before archiving
    const checks = [];

    // Check for outstanding balance
    if (client.account.balanceDue > 0) {
      checks.push({
        type: 'balance',
        message: `Outstanding balance: KSh ${client.account.balanceDue}`,
        blocking: true
      });
    }

    // Check for active orders (would need Order model integration)
    // Simplified: check recent orders
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    if (client.stats.lastOrderDate && client.stats.lastOrderDate > thirtyDaysAgo) {
      checks.push({
        type: 'recent_activity',
        message: 'Recent order activity detected',
        blocking: false
      });
    }

    const blockingChecks = checks.filter(c => c.blocking);
    if (blockingChecks.length > 0) {
      return errorResponse('Cannot archive client with outstanding obligations', 409, {
        checks,
        client: {
          balanceDue: client.account.balanceDue,
          lastOrderDate: client.stats.lastOrderDate
        }
      });
    }

    // Soft delete - mark as inactive
    client.isActive = false;
    client.internalNotes = `${client.internalNotes || ''}\n\n[ARCHIVED ${new Date().toISOString()}] ${session.user.name}`;
    await client.save();

    return successResponse({
      message: 'Client archived successfully',
      clientNumber: client.clientNumber,
      name: client.name,
      archivedAt: new Date(),
      warnings: checks.filter(c => !c.blocking)
    });

  } catch (error: any) {
    console.error('Error archiving client:', error);
    return errorResponse(error.message || 'Failed to archive client', 500);
  }
}

// Helper functions
function normalizePhone(phone: string): string {
  const cleaned = phone.replace(/\s/g, '');
  if (cleaned.startsWith('+254')) return cleaned;
  if (cleaned.startsWith('0')) return '+254' + cleaned.substring(1);
  return cleaned;
}

function generateFlagExplanations(client: any): Record<string, string> {
  const explanations: Record<string, string> = {};
  
  if (client.flags.isSlowPayer) {
    explanations.isSlowPayer = `Average payment time ${client.account.averagePaymentDays} days (terms: ${client.paymentTerms})`;
  }
  
  if (client.flags.requiresDeposit) {
    explanations.requiresDeposit = client.flags.isSlowPayer ? 
      'Auto-enabled due to slow payment history' : 
      'Required for new clients or high-value orders';
  }
  
  if (client.flags.frequentChanger) {
    explanations.frequentChanger = 'Modified multiple orders after confirmation';
  }
  
  if (client.flags.highMaintenance) {
    explanations.highMaintenance = 'High volume of support communications';
  }
  
  if (client.flags.specialHandling) {
    const fragileTag = client.tags.find((t: any) => t.tag === 'Fragile handler');
    explanations.specialHandling = fragileTag ? 'Tagged: Fragile handler' : 'Special process required';
  }
  
  return explanations;
}

function getTagColor(tag: string): string {
  const colorMap: Record<string, string> = {
    'Fragile handler': 'red',
    'VIP Treatment': 'gold',
    'Net 30 approved': 'green',
    'Net 60 only': 'blue',
    'Cash only': 'gray',
    'Priority delivery': 'purple'
  };
  return colorMap[tag] || 'default';
}
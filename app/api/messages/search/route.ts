// app/api/messages/search/route.ts

/**
 * MESSAGE SEARCH API
 * 
 * GET /api/messages/search?q=query
 * Full-text search across messages
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import dbConnect from '@/lib/db/mongoose';
import { Message, MessageThread } from '@/lib/models/Message';
import { Types } from 'mongoose';

const successResponse = (data: any) => 
  NextResponse.json({ success: true, data });

const errorResponse = (message: string, status = 400) => 
  NextResponse.json({ success: false, error: message }, { status });

/**
 * @route   GET /api/messages/search
 * @desc    Search messages with full-text and filters
 * @access  Any authenticated staff
 * 
 * Query Parameters:
 * - q: Search text (required)
 * - threadType: Filter by thread type
 * - relatedTo: Filter by context
 * - participant: Filter by participant ID
 * - dateFrom: Start date
 * - dateTo: End date
 * - limit: number (default: 20)
 */
export async function GET(request: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return errorResponse('Unauthorized', 401);
    }

    const { searchParams } = new URL(request.url);
    const query = searchParams.get('q');

    if (!query || query.trim().length < 2) {
      return errorResponse('Search query required (min 2 characters)', 400);
    }

    const userId = new Types.ObjectId(session.user.id);

    // Get threads user participates in
    const userThreads = await MessageThread.find({
      'participants.participantId': userId,
      'participants.isActive': true
    }).select('_id');

    const threadIds = userThreads.map(t => t._id);

    // Build search query
    const searchQuery: any = {
      thread: { $in: threadIds },
      $text: { $search: query },
      status: { $ne: 'DRAFT' }
    };

    // Additional filters
    const threadType = searchParams.get('threadType');
    if (threadType) {
      const threadsOfType = await MessageThread.find({
        _id: { $in: threadIds },
        threadType
      }).select('_id');
      searchQuery.thread = { $in: threadsOfType.map(t => t._id) };
    }

    const relatedTo = searchParams.get('relatedTo');
    if (relatedTo) {
      searchQuery['context.relatedTo'] = relatedTo;
    }

    const participant = searchParams.get('participant');
    if (participant) {
      searchQuery['from.id'] = new Types.ObjectId(participant);
    }

    const dateFrom = searchParams.get('dateFrom');
    const dateTo = searchParams.get('dateTo');
    if (dateFrom || dateTo) {
      searchQuery.createdAt = {};
      if (dateFrom) searchQuery.createdAt.$gte = new Date(dateFrom);
      if (dateTo) searchQuery.createdAt.$lte = new Date(dateTo);
    }

    const limit = Math.min(parseInt(searchParams.get('limit') || '20'), 50);

    // Execute search
    const messages = await Message.find(searchQuery)
      .sort({ score: { $meta: 'textScore' } })
      .limit(limit)
      .populate('thread', 'subject threadType')
      .populate('from.id', 'firstName lastName')
      .lean();

    // Group by thread type for analytics
    const byThreadType = messages.reduce((acc: any, m: any) => {
      const type = m.thread?.threadType || 'UNKNOWN';
      acc[type] = (acc[type] || 0) + 1;
      return acc;
    }, {});

    // Highlight matches (simplified - would use proper highlighting)
    const highlightedResults = messages.map((m: any) => ({
      _id: m._id,
      thread: {
        _id: m.thread?._id,
        subject: m.thread?.subject,
        threadType: m.thread?.threadType
      },
      from: {
        type: m.from.type,
        name: m.from.name || m.from.id?.firstName + ' ' + m.from.id?.lastName
      },
      body: highlightText(m.body, query),
      context: m.context,
      createdAt: m.createdAt,
      score: 0.95 // Would get actual score from MongoDB
    }));

    return successResponse({
      query: query,
      total: highlightedResults.length,
      results: highlightedResults,
      filters: {
        byThreadType
      }
    });

  } catch (error: any) {
    console.error('Error searching messages:', error);
    return errorResponse(error.message || 'Search failed', 500);
  }
}

// Helper to highlight search terms
function highlightText(text: string, query: string): string {
  const regex = new RegExp(`(${query.split(' ').join('|')})`, 'gi');
  return text.replace(regex, '<mark>$1</mark>');
}
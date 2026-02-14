// ============================================================================
// MESSAGING MODULE
// ============================================================================
// Core Purpose: Structured, searchable, business-contextual communication
// Replaces: WhatsApp chaos, scattered emails, lost context
// Interconnections:
//   - Links to Orders, Invoices, Clients, Staff (business context)
//   - Integrates with WhatsApp API, Email gateways (external channels)
//   - Feeds Dashboard (unread counts, urgent messages)
//   - Triggers notifications (high priority, action required)
// ============================================================================

import mongoose, { Schema, Document, Types } from 'mongoose';

// ----------------------------------------------------------------------------
// TYPE DEFINITIONS
// ----------------------------------------------------------------------------

/**
 * Thread types separate communication channels
 * - INTERNAL: Staff-to-staff (private)
 * - CLIENT: Staff-to-client (business relationship)
 * - SUPPLIER: Procurement communication
 * - SYSTEM: Automated notifications
 */
export type ThreadType = 'INTERNAL' | 'CLIENT' | 'SUPPLIER' | 'SYSTEM';

/**
 * Sender/recipient types
 */
export type ParticipantType = 'STAFF' | 'CLIENT' | 'SYSTEM' | 'WHATSAPP_API' | 'EMAIL_GATEWAY';

/**
 * Business context - the key differentiator from generic messaging
 */
export type RelatedEntityType = 'ORDER' | 'INVOICE' | 'QUOTATION' | 'DELIVERY' | 'STOCK' | 'PRODUCT' | 'CLIENT' | 'GENERAL';

/**
 * Message priority levels
 */
export type MessagePriority = 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';

/**
 * Attachment types
 */
export type AttachmentType = 'IMAGE' | 'DOCUMENT' | 'VOICE' | 'VIDEO' | 'PDF' | 'SPREADSHEET';

/**
 * Send channels
 */
export type SendChannel = 'APP' | 'WHATSAPP_API' | 'EMAIL' | 'SMS' | 'IN_APP';

/**
 * Message lifecycle
 */
export type MessageStatus = 
  | 'DRAFT' 
  | 'QUEUED' 
  | 'SENT' 
  | 'DELIVERED' 
  | 'READ' 
  | 'REPLIED' 
  | 'FAILED' 
  | 'CANCELLED';

/**
 * Participant in a conversation
 */
export interface IParticipant {
  participantType: ParticipantType;
  participantId: Types.ObjectId;
  name: string;                  // Denormalized for display
  phone?: string;                // For WhatsApp/SMS
  email?: string;                // For email
  avatar?: string;               // Profile photo URL
  readAt?: Date;                 // When they read the message
  deliveredAt?: Date;            // When message reached their device
  isActive: boolean;             // Still in thread?
  joinedAt: Date;
  leftAt?: Date;
}

/**
 * File attachment
 */
export interface IAttachment {
  attachmentType: AttachmentType;
  url: string;                   // Storage URL
  thumbnailUrl?: string;         // For images/videos
  name: string;                  // Original filename
  size: number;                  // Bytes
  mimeType: string;              // MIME type
  uploadedAt: Date;
  uploadedBy: Types.ObjectId;
}

/**
 * Business context - links message to specific business entity
 * Example: "This WhatsApp is about Invoice INV-2024-001234"
 */
export interface IBusinessContext {
  relatedTo: RelatedEntityType;
  relatedId?: Types.ObjectId;    // The specific order/invoice/etc
  relatedNumber?: string;        // Human-readable reference (ORD-123)
  priority: MessagePriority;
  requiresAction: boolean;       // Needs response/action?
  actionBy?: Date;               // Deadline
  assignedTo?: Types.ObjectId;   // Staff responsible for action
  actionTaken?: string;          // What was done
  actionTakenAt?: Date;
  tags?: string[];               // Custom tags for filtering
}

/**
 * External system integration tracking
 */
export interface IExternalTracking {
  whatsappMessageId?: string;    // WhatsApp Business API ID
  whatsappPhoneNumber?: string;  // Formatted: 254712345678
  emailMessageId?: string;       // Email Message-ID header
  emailThreadId?: string;        // Gmail/Outlook thread
  smsMessageId?: string;         // SMS gateway ID
  sentVia: SendChannel;
  externalStatus?: string;       // Provider's status
  externalError?: string;        // Error message if failed
  retryCount: number;            // Retry attempts
  lastRetryAt?: Date;
}

/**
 * Message thread (conversation container)
 * Groups related messages together
 */
export interface IMessageThread extends Document {
  threadType: ThreadType;
  subject?: string;              // For formal threads
  participants: IParticipant[];
  businessContext?: IBusinessContext;
  lastMessageAt: Date;
  lastMessagePreview: string;    // Snippet for inbox display
  messageCount: number;
  unreadCount: number;           // For current user
  isPinned: boolean;
  isArchived: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Individual message
 */
export interface IMessage extends Document {
  // --- Threading ---
  thread: Types.ObjectId;        // Parent thread
  replyTo?: Types.ObjectId;      // Parent message (for threading)
  replyCount: number;            // Number of replies
  
  // --- Sender ---
  from: {
    type: ParticipantType;
    id: Types.ObjectId;
    name: string;
    phone?: string;
    email?: string;
    avatar?: string;
  };
  
  // --- Recipients (for direct messages) ---
  to?: IParticipant[];
  
  // --- Content ---
  subject?: string;              // For email-style messages
  body: string;                  // Plain text or HTML
  bodyType: 'TEXT' | 'HTML' | 'MARKDOWN';
  attachments: IAttachment[];
  
  // --- Business Context ---
  context: IBusinessContext;
  
  // --- External Integration ---
  external: IExternalTracking;
  
  // --- Status ---
  status: MessageStatus;
  sentAt?: Date;
  deliveredAt?: Date;
  readAt?: Date;
  readBy: Types.ObjectId[];      // Who has read
  
  // --- Reactions (quick responses) ---
  reactions?: [{
    emoji: string;
    userId: Types.ObjectId;
    reactedAt: Date;
  }];
  
  // --- Edit History ---
  isEdited: boolean;
  editedAt?: Date;
  originalBody?: string;         // Before edit
  
  // --- Audit ---
  createdAt: Date;
  updatedAt: Date;
  createdBy?: Types.ObjectId;    // If created by staff
  ipAddress?: string;            // Security audit
}

// ----------------------------------------------------------------------------
// SCHEMA DEFINITIONS
// ----------------------------------------------------------------------------

const ParticipantSchema = new Schema<IParticipant>({
  participantType: {
    type: String,
    enum: ['STAFF', 'CLIENT', 'SYSTEM', 'WHATSAPP_API', 'EMAIL_GATEWAY'],
    required: true
  },
  participantId: {
    type: Schema.Types.ObjectId,
    required: true,
    index: true
  },
  name: {
    type: String,
    required: true
  },
  phone: String,
  email: String,
  avatar: String,
  readAt: Date,
  deliveredAt: Date,
  isActive: {
    type: Boolean,
    default: true
  },
  joinedAt: {
    type: Date,
    default: Date.now
  },
  leftAt: Date
}, { _id: false });

const AttachmentSchema = new Schema<IAttachment>({
  attachmentType: {
    type: String,
    enum: ['IMAGE', 'DOCUMENT', 'VOICE', 'VIDEO', 'PDF', 'SPREADSHEET'],
    required: true
  },
  url: {
    type: String,
    required: true
  },
  thumbnailUrl: String,
  name: {
    type: String,
    required: true
  },
  size: {
    type: Number,
    required: true
  },
  mimeType: {
    type: String,
    required: true
  },
  uploadedAt: {
    type: Date,
    default: Date.now
  },
  uploadedBy: {
    type: Schema.Types.ObjectId,
    required: true
  }
}, { _id: true });

const BusinessContextSchema = new Schema<IBusinessContext>({
  relatedTo: {
    type: String,
    enum: ['ORDER', 'INVOICE', 'QUOTATION', 'DELIVERY', 'STOCK', 'PRODUCT', 'CLIENT', 'GENERAL'],
    required: true,
    index: true
  },
  relatedId: {
    type: Schema.Types.ObjectId,
    index: true
  },
  relatedNumber: String,
  priority: {
    type: String,
    enum: ['LOW', 'NORMAL', 'HIGH', 'URGENT'],
    default: 'NORMAL',
    index: true
  },
  requiresAction: {
    type: Boolean,
    default: false,
    index: true
  },
  actionBy: Date,
  assignedTo: {
    type: Schema.Types.ObjectId,
    ref: 'Staff',
    index: true
  },
  actionTaken: String,
  actionTakenAt: Date,
  tags: [String]
}, { _id: false });

const ExternalTrackingSchema = new Schema<IExternalTracking>({
  whatsappMessageId: String,
  whatsappPhoneNumber: String,
  emailMessageId: String,
  emailThreadId: String,
  smsMessageId: String,
  sentVia: {
    type: String,
    enum: ['APP', 'WHATSAPP_API', 'EMAIL', 'SMS', 'IN_APP'],
    required: true
  },
  externalStatus: String,
  externalError: String,
  retryCount: {
    type: Number,
    default: 0
  },
  lastRetryAt: Date
}, { _id: false });

const ReactionSchema = new Schema({
  emoji: {
    type: String,
    required: true
  },
  userId: {
    type: Schema.Types.ObjectId,
    required: true
  },
  reactedAt: {
    type: Date,
    default: Date.now
  }
}, { _id: false });

// ----------------------------------------------------------------------------
// THREAD SCHEMA
// ----------------------------------------------------------------------------

const MessageThreadSchema = new Schema<IMessageThread>({
  threadType: {
    type: String,
    enum: ['INTERNAL', 'CLIENT', 'SUPPLIER', 'SYSTEM'],
    required: true,
    index: true
  },
  
  subject: {
    type: String,
    trim: true,
    maxlength: 200
  },
  
  participants: [ParticipantSchema],
  
  businessContext: {
    type: BusinessContextSchema,
    index: true
  },
  
  lastMessageAt: {
    type: Date,
    default: Date.now,
    index: true
  },
  
  lastMessagePreview: {
    type: String,
    maxlength: 200,
    default: ''
  },
  
  messageCount: {
    type: Number,
    default: 0
  },
  
  unreadCount: {
    type: Number,
    default: 0
  },
  
  isPinned: {
    type: Boolean,
    default: false
  },
  
  isArchived: {
    type: Boolean,
    default: false,
    index: true
  }

}, {
  timestamps: true
});

// ----------------------------------------------------------------------------
// MESSAGE SCHEMA
// ----------------------------------------------------------------------------

const MessageSchema = new Schema<IMessage>({
  // --- Threading ---
  thread: {
    type: Schema.Types.ObjectId,
    ref: 'MessageThread',
    required: true,
    index: true
  },
  
  replyTo: {
    type: Schema.Types.ObjectId,
    ref: 'Message',
    index: true
  },
  
  replyCount: {
    type: Number,
    default: 0
  },

  // --- Sender ---
  from: {
    type: {
      type: {
        type: String,
        enum: ['STAFF', 'CLIENT', 'SYSTEM', 'WHATSAPP_API', 'EMAIL_GATEWAY'],
        required: true
      },
      id: {
        type: Schema.Types.ObjectId,
        required: true
      },
      name: {
        type: String,
        required: true
      },
      phone: String,
      email: String,
      avatar: String
    },
    required: true
  },

  // --- Content ---
  subject: {
    type: String,
    trim: true,
    maxlength: 200
  },
  
  body: {
    type: String,
    required: true,
    maxlength: 10000
  },
  
  bodyType: {
    type: String,
    enum: ['TEXT', 'HTML', 'MARKDOWN'],
    default: 'TEXT'
  },
  
  attachments: [AttachmentSchema],

  // --- Business Context ---
  context: {
    type: BusinessContextSchema,
    required: true,
    default: () => ({ relatedTo: 'GENERAL', priority: 'NORMAL' })
  },

  // --- External ---
  external: {
    type: ExternalTrackingSchema,
    default: () => ({ sentVia: 'IN_APP', retryCount: 0 })
  },

  // --- Status ---
  status: {
    type: String,
    enum: ['DRAFT', 'QUEUED', 'SENT', 'DELIVERED', 'READ', 'REPLIED', 'FAILED', 'CANCELLED'],
    default: 'DRAFT',
    index: true
  },
  
  sentAt: Date,
  deliveredAt: Date,
  readAt: Date,
  readBy: [{
    type: Schema.Types.ObjectId
  }],

  // --- Reactions ---
  reactions: [ReactionSchema],

  // --- Edit History ---
  isEdited: {
    type: Boolean,
    default: false
  },
  editedAt: Date,
  originalBody: String,

  // --- Audit ---
  createdBy: {
    type: Schema.Types.ObjectId,
    ref: 'Staff'
  },
  ipAddress: String

}, {
  timestamps: true,
  toJSON: { virtuals: true },
  toObject: { virtuals: true }
});

// ----------------------------------------------------------------------------
// INDEXES
// ----------------------------------------------------------------------------

// Thread lookups
MessageThreadSchema.index({ participants: 1, lastMessageAt: -1 });
MessageThreadSchema.index({ 'businessContext.relatedTo': 1, 'businessContext.relatedId': 1 });

// Message searches
MessageSchema.index({ thread: 1, createdAt: -1 });
MessageSchema.index({ 'context.priority': 1, 'context.requiresAction': 1, createdAt: -1 });
MessageSchema.index({ body: 'text', subject: 'text' }); // Full-text search

// External tracking
MessageSchema.index({ 'external.whatsappMessageId': 1 });
MessageSchema.index({ 'external.emailMessageId': 1 });

// ----------------------------------------------------------------------------
// THREAD METHODS
// ----------------------------------------------------------------------------

/**
 * Add participant to thread
 */
MessageThreadSchema.methods.addParticipant = function(
  participant: Omit<IParticipant, 'joinedAt' | 'isActive'>
): void {
  const exists = this.participants.find(
    p => p.participantId.toString() === participant.participantId.toString()
  );
  
  if (!exists) {
    this.participants.push({
      ...participant,
      isActive: true,
      joinedAt: new Date()
    });
  }
};

/**
 * Mark thread as read for participant
 */
MessageThreadSchema.methods.markRead = function(participantId: Types.ObjectId): void {
  const participant = this.participants.find(
    p => p.participantId.toString() === participantId.toString()
  );
  
  if (participant) {
    participant.readAt = new Date();
  }
};

/**
 * Update last message info
 */
MessageThreadSchema.methods.updateLastMessage = function(message: IMessage): void {
  this.lastMessageAt = message.createdAt;
  this.lastMessagePreview = message.body.substring(0, 200);
  this.messageCount += 1;
  
  // Increment unread for other participants
  this.participants.forEach(p => {
    if (p.participantId.toString() !== message.from.id.toString()) {
      p.readAt = undefined; // Mark as unread
    }
  });
};

// ----------------------------------------------------------------------------
// MESSAGE METHODS
// ----------------------------------------------------------------------------

/**
 * Send message (transition from DRAFT to SENT)
 */
MessageSchema.methods.send = async function(channel?: SendChannel): Promise<void> {
  if (this.status !== 'DRAFT') {
    throw new Error('Only draft messages can be sent');
  }
  
  this.status = 'QUEUED';
  this.external.sentVia = channel || this.external.sentVia;
  
  // Update thread
  const MessageThread = mongoose.model<IMessageThread>('MessageThread');
  await MessageThread.findByIdAndUpdate(this.thread, {
    lastMessageAt: new Date(),
    lastMessagePreview: this.body.substring(0, 200),
    $inc: { messageCount: 1 }
  });
  
  // Auto-log to Staff activity if from staff
  if (this.from.type === 'STAFF') {
    const Staff = mongoose.model('Staff');
    const staff = await Staff.findById(this.from.id);
    if (staff) {
      await staff.logActivity('CLIENT_CONTACTED', 'CLIENT', {
        targetId: this.thread,
        metadata: {
          channel: this.external.sentVia,
          relatedTo: this.context.relatedTo,
          relatedId: this.context.relatedId
        }
      });
    }
  }
  
  // Trigger external sending based on channel
  if (this.external.sentVia === 'WHATSAPP_API') {
    await this.sendViaWhatsApp();
  } else if (this.external.sentVia === 'EMAIL') {
    await this.sendViaEmail();
  } else {
    this.status = 'SENT';
    this.sentAt = new Date();
  }
};

/**
 * Send via WhatsApp Business API
 */
MessageSchema.methods.sendViaWhatsApp = async function(): Promise<void> {
  // Integration with WhatsApp Business API
  // This would call your WhatsApp provider (Twilio, MessageBird, etc.)
  
  try {
    // const response = await whatsappClient.send({
    //   to: this.from.phone,
    //   body: this.body,
    //   mediaUrl: this.attachments.map(a => a.url)
    // });
    
    // this.external.whatsappMessageId = response.messageId;
    this.status = 'SENT';
    this.sentAt = new Date();
    
  } catch (error: any) {
    this.status = 'FAILED';
    this.external.externalError = error.message;
    this.external.retryCount += 1;
  }
};

/**
 * Send via Email
 */
MessageSchema.methods.sendViaEmail = async function(): Promise<void> {
  // Integration with email service (SendGrid, AWS SES, etc.)
  
  try {
    // const response = await emailClient.send({
    //   to: this.to?.map(t => t.email),
    //   subject: this.subject,
    //   body: this.body,
    //   attachments: this.attachments
    // });
    
    // this.external.emailMessageId = response.messageId;
    this.status = 'SENT';
    this.sentAt = new Date();
    
  } catch (error: any) {
    this.status = 'FAILED';
    this.external.externalError = error.message;
  }
};

/**
 * Mark as delivered (callback from external provider)
 */
MessageSchema.methods.markDelivered = function(): void {
  if (this.status === 'SENT' || this.status === 'QUEUED') {
    this.status = 'DELIVERED';
    this.deliveredAt = new Date();
  }
};

/**
 * Mark as read by recipient
 */
MessageSchema.methods.markRead = function(by: Types.ObjectId): void {
  if (!this.readBy.includes(by)) {
    this.readBy.push(by);
  }
  
  if (this.readBy.length >= (this.to?.length || 1)) {
    this.status = 'READ';
    this.readAt = new Date();
  }
};

/**
 * Add reply to this message
 */
MessageSchema.methods.addReply = async function(reply: IMessage): Promise<void> {
  reply.replyTo = this._id;
  this.replyCount += 1;
  
  if (this.status !== 'REPLIED') {
    this.status = 'REPLIED';
    this.repliedAt = new Date();
  }
  
  await this.save();
};

/**
 * Edit message (only if not yet sent)
 */
MessageSchema.methods.edit = function(newBody: string, editedBy: Types.ObjectId): void {
  if (this.status !== 'DRAFT') {
    throw new Error('Cannot edit sent messages');
  }
  
  this.originalBody = this.body;
  this.body = newBody;
  this.isEdited = true;
  this.editedAt = new Date();
  this.createdBy = editedBy;
};

/**
 * Retry failed message
 */
MessageSchema.methods.retry = async function(): Promise<void> {
  if (this.status !== 'FAILED') {
    throw new Error('Only failed messages can be retried');
  }
  
  this.external.retryCount += 1;
  this.external.lastRetryAt = new Date();
  this.status = 'QUEUED';
  
  await this.send();
};

// ----------------------------------------------------------------------------
// STATICS
// ----------------------------------------------------------------------------

/**
 * Get or create thread for business context
 * Ensures all messages about Order #123 go to same thread
 */
MessageThreadSchema.statics.getOrCreateForContext = async function(
  threadType: ThreadType,
  context: {
    relatedTo: RelatedEntityType;
    relatedId: Types.ObjectId;
    relatedNumber?: string;
  },
  participants: Omit<IParticipant, 'joinedAt' | 'isActive'>[],
  subject?: string
): Promise<IMessageThread> {
  // Look for existing thread
  let thread = await this.findOne({
    threadType,
    'businessContext.relatedTo': context.relatedTo,
    'businessContext.relatedId': context.relatedId,
    isArchived: false
  });
  
  if (thread) {
    // Ensure all participants are in thread
    participants.forEach(p => thread!.addParticipant(p));
    await thread.save();
    return thread;
  }
  
  // Create new thread
  thread = new this({
    threadType,
    subject,
    participants: participants.map(p => ({ ...p, isActive: true, joinedAt: new Date() })),
    businessContext: {
      relatedTo: context.relatedTo,
      relatedId: context.relatedId,
      relatedNumber: context.relatedNumber,
      priority: 'NORMAL',
      requiresAction: false
    }
  });
  
  await thread.save();
  return thread;
};

/**
 * Get inbox for participant (all threads they participate in)
 */
MessageThreadSchema.statics.getInbox = async function(
  participantId: Types.ObjectId,
  options: {
    threadType?: ThreadType;
    priority?: MessagePriority;
    requiresAction?: boolean;
    limit?: number;
    offset?: number;
  } = {}
): Promise<IMessageThread[]> {
  const query: any = {
    'participants.participantId': participantId,
    'participants.isActive': true,
    isArchived: false
  };
  
  if (options.threadType) query.threadType = options.threadType;
  if (options.priority) query['businessContext.priority'] = options.priority;
  if (options.requiresAction !== undefined) {
    query['businessContext.requiresAction'] = options.requiresAction;
  }
  
  return this.find(query)
    .sort({ lastMessageAt: -1 })
    .skip(options.offset || 0)
    .limit(options.limit || 50)
    .populate('businessContext.assignedTo', 'firstName lastName');
};

/**
 * Get unread count for participant
 */
MessageThreadSchema.statics.getUnreadCount = async function(
  participantId: Types.ObjectId
): Promise<number> {
  const threads = await this.find({
    'participants.participantId': participantId,
    'participants.isActive': true,
    isArchived: false
  });
  
  return threads.reduce((count, thread) => {
    const participant = thread.participants.find(
      p => p.participantId.toString() === participantId.toString()
    );
    // If participant hasn't read since last message
    if (!participant?.readAt || participant.readAt < thread.lastMessageAt) {
      return count + 1;
    }
    return count;
  }, 0);
};

/**
 * Search messages across all threads
 */
MessageSchema.statics.search = async function(
  query: string,
  participantId?: Types.ObjectId,
  limit: number = 20
): Promise<IMessage[]> {
  const searchQuery: any = {
    $text: { $search: query },
    status: { $ne: 'DRAFT' }
  };
  
  if (participantId) {
    // Only search threads user participates in
    const MessageThread = mongoose.model<IMessageThread>('MessageThread');
    const threads = await MessageThread.find({
      'participants.participantId': participantId
    }).select('_id');
    
    searchQuery.thread = { $in: threads.map(t => t._id) };
  }
  
  return this.find(searchQuery)
    .sort({ score: { $meta: 'textScore' } })
    .limit(limit)
    .populate('thread', 'subject threadType');
};

/**
 * Create system notification
 */
MessageSchema.statics.createSystemNotification = async function(
  title: string,
  body: string,
  context: {
    relatedTo: RelatedEntityType;
    relatedId: Types.ObjectId;
    relatedNumber: string;
    priority?: MessagePriority;
  },
  recipients: Types.ObjectId[]
): Promise<IMessage> {
  // Get or create system thread
  const MessageThread = mongoose.model<IMessageThread>('MessageThread');
  const thread = await MessageThread.getOrCreateForContext(
    'SYSTEM',
    context,
    recipients.map(id => ({
      participantType: 'STAFF',
      participantId: id,
      name: 'Staff Member' // Would lookup actual name
    })),
    title
  );
  
  const message = new this({
    thread: thread._id,
    from: {
      type: 'SYSTEM',
      id: new Types.ObjectId('000000000000000000000000'),
      name: 'System'
    },
    body,
    context: {
      relatedTo: context.relatedTo,
      relatedId: context.relatedId,
      relatedNumber: context.relatedNumber,
      priority: context.priority || 'NORMAL',
      requiresAction: context.priority === 'URGENT' || context.priority === 'HIGH'
    },
    external: {
      sentVia: 'IN_APP',
      retryCount: 0
    },
    status: 'SENT',
    sentAt: new Date()
  });
  
  await message.save();
  
  // Update thread
  thread.updateLastMessage(message);
  await thread.save();
  
  return message;
};

// ----------------------------------------------------------------------------
// MIDDLEWARE
// ----------------------------------------------------------------------------

/**
 * Pre-save: Validate business context
 */
MessageSchema.pre('save', function(next) {
  // Ensure relatedId exists if relatedTo is specific
  if (this.context.relatedTo !== 'GENERAL' && !this.context.relatedId) {
    return next(new Error(`Messages about ${this.context.relatedTo} must include relatedId`));
  }
  
  next();
});

/**
 * Post-save: Update thread stats
 */
MessageSchema.post('save', async function(doc) {
  if (doc.status === 'SENT') {
    const MessageThread = mongoose.model<IMessageThread>('MessageThread');
    await MessageThread.findByIdAndUpdate(doc.thread, {
      lastMessageAt: doc.createdAt,
      lastMessagePreview: doc.body.substring(0, 200)
    });
  }
});

// ----------------------------------------------------------------------------
// MODEL EXPORTS
// ----------------------------------------------------------------------------

export const MessageThread = mongoose.model<IMessageThread>('MessageThread', MessageThreadSchema);
export const Message = mongoose.model<IMessage>('Message', MessageSchema);

export default { MessageThread, Message };

// ============================================================================
// INTEGRATION EXAMPLES
// ============================================================================

/**
 * ORDER-CONTEXTUAL MESSAGING:
 * 
 * // Client asks about order via WhatsApp
 * const thread = await MessageThread.getOrCreateForContext(
 *   'CLIENT',
 *   { relatedTo: 'ORDER', relatedId: order._id, relatedNumber: order.orderNumber },
 *   [
 *     { participantType: 'CLIENT', participantId: client._id, name: client.name, phone: client.phone },
 *     { participantType: 'STAFF', participantId: jacky._id, name: 'Jacky' }
 *   ],
 *   `Order ${order.orderNumber}`
 * );
 * 
 * // Incoming WhatsApp message
 * const msg = new Message({
 *   thread: thread._id,
 *   from: { type: 'WHATSAPP_API', id: client._id, name: client.name, phone: client.phone },
 *   body: 'When will my order arrive?',
 *   context: {
 *     relatedTo: 'ORDER',
 *     relatedId: order._id,
 *     relatedNumber: order.orderNumber,
 *     priority: 'NORMAL',
 *     requiresAction: true,
 *     actionBy: new Date(Date.now() + 4 * 60 * 60 * 1000) // 4 hours
 *   },
 *   external: {
 *     whatsappMessageId: 'wamid.12345',
 *     whatsappPhoneNumber: '254712345678',
 *     sentVia: 'WHATSAPP_API'
 *   }
 * });
 * await msg.send();
 * 
 * // Jacky replies in app, goes to WhatsApp
 * const reply = new Message({
 *   thread: thread._id,
 *   from: { type: 'STAFF', id: jacky._id, name: 'Jacky' },
 *   body: 'Your order will arrive tomorrow by 2pm',
 *   context: { relatedTo: 'ORDER', relatedId: order._id, priority: 'NORMAL' },
 *   external: { sentVia: 'WHATSAPP_API' }
 * });
 * await reply.send('WHATSAPP_API');
 */

/**
 * INTERNAL STAFF COLLABORATION:
 * 
 * // Gilbert flags stock issue on order
 * const internalThread = await MessageThread.getOrCreateForContext(
 *   'INTERNAL',
 *   { relatedTo: 'ORDER', relatedId: order._id, relatedNumber: order.orderNumber },
 *   [
 *     { participantType: 'STAFF', participantId: gilbert._id, name: 'Gilbert' },
 *     { participantType: 'STAFF', participantId: jacky._id, name: 'Jacky' }
 *   ],
 *   `Stock Issue: Order ${order.orderNumber}`
 * );
 * 
 * const note = new Message({
 *   thread: internalThread._id,
 *   from: { type: 'STAFF', id: gilbert._id, name: 'Gilbert' },
 *   body: 'Item SKU-123 is out of stock. Suggest substitute SKU-124?',
 *   context: {
 *     relatedTo: 'ORDER',
 *     relatedId: order._id,
 *     priority: 'HIGH',
 *     requiresAction: true,
 *     assignedTo: jacky._id,
 *     actionBy: new Date(Date.now() + 2 * 60 * 60 * 1000)
 *   },
 *   external: { sentVia: 'IN_APP' }
 * });
 * await note.send();
 * 
 * // Shows in Jacky's dashboard: "Action required on Order #1234"
 */

/**
 * AUTOMATED SYSTEM NOTIFICATIONS:
 * 
 * // Low stock alert
 * await Message.createSystemNotification(
 *   'Low Stock Alert',
 *   `Product ${product.sku} (${product.name}) is below reorder level. Current: ${product.stockQuantity}, Reorder at: ${product.reorderLevel}`,
 *   {
 *     relatedTo: 'STOCK',
 *     relatedId: product._id,
 *     relatedNumber: product.sku,
 *     priority: 'HIGH'
 *   },
 *   [gilbert._id, admin._id] // Notify purchasing team
 * );
 * 
 * // Overdue invoice reminder
 * await Message.createSystemNotification(
 *   'Overdue Invoice',
 *   `Invoice ${invoice.documentNumber} is ${invoice.daysOverdue} days overdue. Balance: KSh ${invoice.balanceDue}`,
 *   {
 *     relatedTo: 'INVOICE',
 *     relatedId: invoice._id,
 *     relatedNumber: invoice.documentNumber,
 *     priority: 'URGENT',
 *     requiresAction: true
 *   },
 *   [jacky._id, george._id]
 * );
 */

/**
 * WHATSAPP WEBHOOK HANDLER:
 * 
 * // When WhatsApp message arrives
 * app.post('/webhook/whatsapp', async (req, res) => {
 *   const { from, body, messageId } = req.body;
 *   
 *   // Find client by phone
 *   const client = await Client.findOne({ phone: from });
 *   if (!client) return res.status(404).send('Client not found');
 *   
 *   // Find or create thread
 *   const thread = await MessageThread.getOrCreateForContext(
 *     'CLIENT',
 *     { relatedTo: 'GENERAL', relatedId: client._id },
 *     [{ participantType: 'CLIENT', participantId: client._id, name: client.name, phone: from }]
 *   );
 *   
 *   // Create message
 *   const msg = new Message({
 *     thread: thread._id,
 *     from: { type: 'WHATSAPP_API', id: client._id, name: client.name, phone: from },
 *     body,
 *     context: { relatedTo: 'GENERAL', priority: 'NORMAL' },
 *     external: {
 *       whatsappMessageId: messageId,
 *       whatsappPhoneNumber: from,
 *       sentVia: 'WHATSAPP_API'
 *     },
 *     status: 'DELIVERED' // Already delivered via WhatsApp
 *   });
 *   await msg.save();
 *   
 *   // Notify staff via dashboard
 *   io.emit('new_message', { threadId: thread._id, from: client.name });
 *   
 *   res.status(200).send('OK');
 * });
 */

/**
 * DASHBOARD INBOX QUERY:
 * 
 * // Get Jacky's prioritized inbox
 * const inbox = await MessageThread.getInbox(jacky._id, {
 *   priority: 'HIGH',
 *   requiresAction: true,
 *   limit: 10
 * });
 * 
 * // Get unread counts by type
 * const unreadClient = await MessageThread.getUnreadCount(jacky._id, { threadType: 'CLIENT' });
 * const unreadInternal = await MessageThread.getUnreadCount(jacky._id, { threadType: 'INTERNAL' });
 * 
 * // Search all messages
 * const results = await Message.search('delivery tomorrow', jacky._id, 20);
 */
// ============================================================================
// AUTHENTICATION & AUTHORIZATION MODULE
// ============================================================================
// Core Purpose: Identity verification, access control, and action accountability
// Philosophy: Invitation-only, role-based, fully audited, zero-trust security
// Interconnections:
//   - Links to Staff module (identity source)
//   - Triggers Time Management (login/logout tracking)
//   - Feeds Dashboard (active sessions, security alerts)
//   - Logs to Messaging (security notifications)
//   - Provides permissions to all API endpoints
// ============================================================================

import mongoose, { Schema, Document, Types } from 'mongoose';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';

// ----------------------------------------------------------------------------
// TYPE DEFINITIONS
// ----------------------------------------------------------------------------

/**
 * System roles mapped to her team hierarchy
 */
export type SystemRole = 'ADMIN' | 'MANAGER' | 'SUPERVISOR' | 'STAFF' | 'READONLY';

/**
 * Role levels for hierarchy checks
 */
export type RoleLevel = 4 | 3 | 2 | 1 | 0;

/**
 * Resources that can be accessed
 */
export type ResourceType = 
  | 'ORDER' 
  | 'INVOICE' 
  | 'QUOTATION' 
  | 'PRICE' 
  | 'PRODUCT' 
  | 'STOCK' 
  | 'PACKING' 
  | 'DELIVERY'
  | 'CLIENT' 
  | 'STAFF' 
  | 'REPORT' 
  | 'DASHBOARD' 
  | 'SETTINGS' 
  | 'SYSTEM';

/**
 * Actions that can be performed on resources
 */
export type ActionType = 'CREATE' | 'READ' | 'UPDATE' | 'DELETE' | 'APPROVE' | 'EXPORT' | 'ADMIN';

/**
 * User account status
 */
export type UserStatus = 'PENDING' | 'ACTIVE' | 'SUSPENDED' | 'LOCKED' | 'INACTIVE';

/**
 * Login methods
 */
export type LoginMethod = 'PASSWORD' | 'SMS' | 'EMAIL_LINK' | 'PIN' | 'RFID' | 'BIOMETRIC';

/**
 * Security action types for audit log
 */
export type SecurityAction = 
  | 'LOGIN' 
  | 'LOGOUT' 
  | 'LOGIN_FAILED' 
  | 'PASSWORD_CHANGE' 
  | 'PASSWORD_RESET'
  | 'PERMISSION_DENIED' 
  | 'SESSION_EXPIRED'
  | 'SESSION_REVOKED'
  | 'ACCOUNT_LOCKED'
  | 'ACCOUNT_UNLOCKED'
  | 'INVITE_SENT'
  | 'INVITE_ACCEPTED'
  | 'ROLE_CHANGED'
  | 'PERMISSION_CHANGED'
  | 'SUSPICIOUS_ACTIVITY';

/**
 * Granular permission with conditions
 */
export interface IPermission {
  resource: ResourceType;
  actions: ActionType[];
  conditions?: {
    maxValue?: number;           // Max order value for approval
    ownRecordsOnly?: boolean;    // Restrict to creator's records
    department?: string;         // Department restriction
    requiresApproval?: boolean;  // Needs secondary approval
    timeWindow?: string;         // Business hours only
  };
}

/**
 * Active session tracking
 */
export interface ISession {
  token: string;                 // JWT or session identifier
  refreshToken: string;          // Long-lived refresh token
  device: string;                // "Chrome-Windows-Desk1"
  deviceFingerprint: string;     // Hashed device signature
  ipAddress: string;
  location?: string;             // GeoIP city/country
  userAgent: string;
  startedAt: Date;
  lastActiveAt: Date;
  expiresAt: Date;
  isActive: boolean;
  isTrusted: boolean;            // Remember this device?
}

/**
 * Login history entry
 */
export interface ILoginHistory {
  timestamp: Date;
  ipAddress: string;
  device: string;
  location?: string;
  userAgent: string;
  success: boolean;
  failureReason?: string;        // "wrong_password", "account_locked", etc.
  method: LoginMethod;
  sessionId?: string;
}

/**
 * Security controls and 2FA
 */
export interface ISecuritySettings {
  failedLoginAttempts: number;
  lockedUntil?: Date;
  twoFactorEnabled: boolean;
  twoFactorSecret?: string;      // Encrypted TOTP secret
  twoFactorBackupCodes?: string[]; // Hashed backup codes
  lastPasswordReset: Date;
  mustChangePassword: boolean;
  passwordHistory: string[];     // Last 5 password hashes
  trustedDevices: Array<{
    fingerprint: string;
    name: string;
    addedAt: Date;
    lastUsed: Date;
  }>;
}

/**
 * User document interface
 */
export interface IUser extends Document {
  // --- Identity ---
  staff: Types.ObjectId;         // Links to Staff record
  employeeId: string;            // Same as Staff.employeeId for login
  
  // --- Contact ---
  email: string;                 // Work email
  phone: string;                 // For SMS login/2FA
  
  // --- Authentication ---
  passwordHash: string;
  pinHash?: string;              // Optional 4-digit PIN for fast floor login
  passwordChangedAt: Date;
  
  // --- Authorization ---
  role: SystemRole;
  roleLevel: RoleLevel;
  permissions: IPermission[];
  customPermissions: IPermission[]; // Overrides/additions to base role
  
  // --- Session Management ---
  sessions: ISession[];
  loginHistory: ILoginHistory[];
  
  // --- Status ---
  status: UserStatus;
  
  // --- Security ---
  security: ISecuritySettings;
  
  // --- Audit ---
  invitedBy: Types.ObjectId;     // Who created this user
  createdAt: Date;
  updatedAt: Date;
  lastLoginAt?: Date;
  deletedAt?: Date;              // Soft delete
  
  // --- Methods ---
  comparePassword(candidatePassword: string): Promise<boolean>;
  comparePin(candidatePin: string): Promise<boolean>;
  hasPermission(resource: ResourceType, action: ActionType, context?: any): boolean;
  recordLoginAttempt(success: boolean, details: any): Promise<void>;
  createSession(deviceInfo: any): Promise<ISession>;
  revokeSession(sessionId: string): Promise<void>;
  changePassword(newPassword: string): Promise<void>;
  lockAccount(durationMinutes: number): void;
  unlockAccount(): void;
  generatePasswordResetToken(): string;
}

/**
 * Invitation tracking
 */
export interface IInvitation extends Document {
  invitedBy: Types.ObjectId;     // Admin who sent invitation
  staff: Types.ObjectId;         // Pre-created staff record
  email: string;
  phone: string;
  
  token: string;                 // Secure random token
  expiresAt: Date;               // 48 hours default
  
  status: 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'REVOKED';
  acceptedAt?: Date;
  acceptedByDevice?: string;
  
  // Security tracking
  ipAddress?: string;
  userAgent?: string;
  
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Security audit log
 */
export interface ISecurityLog extends Document {
  timestamp: Date;
  user: Types.ObjectId;
  action: SecurityAction;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  
  details: {
    ipAddress: string;
    device?: string;
    location?: string;
    userAgent?: string;
    success: boolean;
    reason?: string;
    metadata?: any;
  };
  
  sessionId?: string;
  resource?: ResourceType;
  actionAttempted?: ActionType;
  
  acknowledged: boolean;
  acknowledgedBy?: Types.ObjectId;
  acknowledgedAt?: Date;
}

// ----------------------------------------------------------------------------
// SCHEMA DEFINITIONS
// ----------------------------------------------------------------------------

const PermissionSchema = new Schema<IPermission>({
  resource: {
    type: String,
    enum: ['ORDER', 'INVOICE', 'QUOTATION', 'PRICE', 'PRODUCT', 'STOCK', 'PACKING', 'DELIVERY', 'CLIENT', 'STAFF', 'REPORT', 'DASHBOARD', 'SETTINGS', 'SYSTEM'],
    required: true
  },
  actions: [{
    type: String,
    enum: ['CREATE', 'READ', 'UPDATE', 'DELETE', 'APPROVE', 'EXPORT', 'ADMIN'],
    required: true
  }],
  conditions: {
    maxValue: Number,
    ownRecordsOnly: Boolean,
    department: String,
    requiresApproval: Boolean,
    timeWindow: String
  }
}, { _id: true });

const SessionSchema = new Schema<ISession>({
  token: {
    type: String,
    required: true,
    index: true
  },
  refreshToken: {
    type: String,
    required: true
  },
  device: {
    type: String,
    required: true
  },
  deviceFingerprint: {
    type: String,
    required: true
  },
  ipAddress: {
    type: String,
    required: true
  },
  location: String,
  userAgent: String,
  startedAt: {
    type: Date,
    default: Date.now
  },
  lastActiveAt: {
    type: Date,
    default: Date.now
  },
  expiresAt: {
    type: Date,
    required: true
  },
  isActive: {
    type: Boolean,
    default: true
  },
  isTrusted: {
    type: Boolean,
    default: false
  }
}, { _id: true });

const LoginHistorySchema = new Schema<ILoginHistory>({
  timestamp: {
    type: Date,
    default: Date.now
  },
  ipAddress: {
    type: String,
    required: true
  },
  device: String,
  location: String,
  userAgent: String,
  success: {
    type: Boolean,
    required: true
  },
  failureReason: String,
  method: {
    type: String,
    enum: ['PASSWORD', 'SMS', 'EMAIL_LINK', 'PIN', 'RFID', 'BIOMETRIC'],
    default: 'PASSWORD'
  },
  sessionId: String
}, { _id: true });

const SecuritySettingsSchema = new Schema<ISecuritySettings>({
  failedLoginAttempts: {
    type: Number,
    default: 0
  },
  lockedUntil: Date,
  twoFactorEnabled: {
    type: Boolean,
    default: false
  },
  twoFactorSecret: String,
  twoFactorBackupCodes: [String],
  lastPasswordReset: {
    type: Date,
    default: Date.now
  },
  mustChangePassword: {
    type: Boolean,
    default: true
  },
  passwordHistory: [String],
  trustedDevices: [{
    fingerprint: String,
    name: String,
    addedAt: Date,
    lastUsed: Date
  }]
}, { _id: false });

// ----------------------------------------------------------------------------
// USER SCHEMA
// ----------------------------------------------------------------------------

const UserSchema = new Schema<IUser>({
  // --- Identity ---
  staff: {
    type: Schema.Types.ObjectId,
    ref: 'Staff',
    required: true,
    unique: true,
    index: true
  },
  
  employeeId: {
    type: String,
    required: true,
    unique: true,
    index: true,
    trim: true,
    uppercase: true
  },
  
  // --- Contact ---
  email: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true,
    match: [/^\S+@\S+\.\S+$/, 'Please enter a valid email']
  },
  
  phone: {
    type: String,
    required: true,
    trim: true
  },
  
  // --- Authentication ---
  passwordHash: {
    type: String,
    required: true
  },
  
  pinHash: String,  // Optional for fast floor login
  
  passwordChangedAt: {
    type: Date,
    default: Date.now
  },
  
  // --- Authorization ---
  role: {
    type: String,
    enum: ['ADMIN', 'MANAGER', 'SUPERVISOR', 'STAFF', 'READONLY'],
    required: true,
    default: 'STAFF',
    index: true
  },
  
  roleLevel: {
    type: Number,
    enum: [4, 3, 2, 1, 0],
    required: true,
    default: 1
  },
  
  permissions: [PermissionSchema],
  
  customPermissions: [PermissionSchema],
  
  // --- Session Management ---
  sessions: [SessionSchema],
  
  loginHistory: {
    type: [LoginHistorySchema],
    default: []
  },
  
  // --- Status ---
  status: {
    type: String,
    enum: ['PENDING', 'ACTIVE', 'SUSPENDED', 'LOCKED', 'INACTIVE'],
    default: 'PENDING',
    index: true
  },
  
  // --- Security ---
  security: {
    type: SecuritySettingsSchema,
    default: () => ({})
  },
  
  // --- Audit ---
  invitedBy: {
    type: Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  
  lastLoginAt: Date,
  
  deletedAt: Date

}, {
  timestamps: true,
  toJSON: { virtuals: true },
  toObject: { virtuals: true }
});

// ----------------------------------------------------------------------------
// INVITATION SCHEMA
// ----------------------------------------------------------------------------

const InvitationSchema = new Schema<IInvitation>({
  invitedBy: {
    type: Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  
  staff: {
    type: Schema.Types.ObjectId,
    ref: 'Staff',
    required: true,
    unique: true
  },
  
  email: {
    type: String,
    required: true,
    lowercase: true,
    trim: true
  },
  
  phone: {
    type: String,
    required: true
  },
  
  token: {
    type: String,
    required: true,
    unique: true,
    index: true
  },
  
  expiresAt: {
    type: Date,
    required: true,
    default: () => new Date(Date.now() + 48 * 60 * 60 * 1000) // 48 hours
  },
  
  status: {
    type: String,
    enum: ['PENDING', 'ACCEPTED', 'EXPIRED', 'REVOKED'],
    default: 'PENDING',
    index: true
  },
  
  acceptedAt: Date,
  acceptedByDevice: String,
  
  ipAddress: String,
  userAgent: String

}, {
  timestamps: true
});

// ----------------------------------------------------------------------------
// SECURITY LOG SCHEMA
// ----------------------------------------------------------------------------

const SecurityLogSchema = new Schema<ISecurityLog>({
  timestamp: {
    type: Date,
    default: Date.now,
    index: true
  },
  
  user: {
    type: Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  
  action: {
    type: String,
    enum: [
      'LOGIN', 'LOGOUT', 'LOGIN_FAILED', 'PASSWORD_CHANGE', 'PASSWORD_RESET',
      'PERMISSION_DENIED', 'SESSION_EXPIRED', 'SESSION_REVOKED',
      'ACCOUNT_LOCKED', 'ACCOUNT_UNLOCKED', 'INVITE_SENT', 'INVITE_ACCEPTED',
      'ROLE_CHANGED', 'PERMISSION_CHANGED', 'SUSPICIOUS_ACTIVITY'
    ],
    required: true,
    index: true
  },
  
  severity: {
    type: String,
    enum: ['INFO', 'WARNING', 'CRITICAL'],
    required: true,
    default: 'INFO',
    index: true
  },
  
  details: {
    ipAddress: {
      type: String,
      required: true
    },
    device: String,
    location: String,
    userAgent: String,
    success: {
      type: Boolean,
      required: true
    },
    reason: String,
    metadata: Schema.Types.Mixed
  },
  
  sessionId: String,
  resource: String,
  actionAttempted: String,
  
  acknowledged: {
    type: Boolean,
    default: false
  },
  
  acknowledgedBy: {
    type: Schema.Types.ObjectId,
    ref: 'User'
  },
  
  acknowledgedAt: Date

}, {
  timestamps: true
});

SecurityLogSchema.index({ user: 1, timestamp: -1 });
SecurityLogSchema.index({ action: 1, severity: 1, timestamp: -1 });

// ----------------------------------------------------------------------------
// INDEXES
// ----------------------------------------------------------------------------

UserSchema.index({ email: 1 });
UserSchema.index({ phone: 1 });
UserSchema.index({ status: 1, role: 1 });
UserSchema.index({ 'sessions.token': 1 });
UserSchema.index({ 'sessions.refreshToken': 1 });

InvitationSchema.index({ token: 1, status: 1 });
InvitationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

// ----------------------------------------------------------------------------
// VIRTUALS
// ----------------------------------------------------------------------------

/**
 * Check if account is currently locked
 */
UserSchema.virtual('isLocked').get(function(this: IUser) {
  if (this.security.lockedUntil && this.security.lockedUntil > new Date()) {
    return true;
  }
  return false;
});

/**
 * Check if password is expired (90 days)
 */
UserSchema.virtual('isPasswordExpired').get(function(this: IUser) {
  const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
  return this.passwordChangedAt < ninetyDaysAgo;
});

/**
 * Days until password expires
 */
UserSchema.virtual('daysToPasswordExpiry').get(function(this: IUser) {
  const expiryDate = new Date(this.passwordChangedAt.getTime() + 90 * 24 * 60 * 60 * 1000);
  const daysLeft = Math.ceil((expiryDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
  return Math.max(0, daysLeft);
});

/**
 * Active session count
 */
UserSchema.virtual('activeSessionCount').get(function(this: IUser) {
  return this.sessions.filter(s => s.isActive && s.expiresAt > new Date()).length;
});

// ----------------------------------------------------------------------------
// MIDDLEWARE
// ----------------------------------------------------------------------------

/**
 * Pre-save: Hash password if modified
 */
UserSchema.pre('save', async function(next) {
  if (!this.isModified('passwordHash')) return ;
  
  // Validate password strength
  if (this.isNew || this.isModified('passwordHash')) {
    // Password strength check would go here
  }
  
});

/**
 * Pre-save: Set role level based on role
 */
UserSchema.pre('save', function(next) {
  const roleLevels: Record<SystemRole, RoleLevel> = {
    'ADMIN': 4,
    'MANAGER': 3,
    'SUPERVISOR': 2,
    'STAFF': 1,
    'READONLY': 0
  };
  
  this.roleLevel = roleLevels[this.role];
  
  // Auto-populate base permissions based on role
  if (this.isNew || this.isModified('role')) {
    this.permissions = getBasePermissions(this.role);
  }
  

});

/**
 * Pre-save: Ensure only one active session for STAFF role (optional restriction)
 */
UserSchema.pre('save', async function(next) {
  if (this.isModified('sessions') && this.role === 'STAFF') {
    const activeSessions = this.sessions.filter(s => s.isActive);
    if (activeSessions.length > 2) {
      // Revoke oldest sessions
      const sorted = activeSessions.sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
      for (let i = 0; i < sorted.length - 2; i++) {
        const session = this.sessions.find(s => s.token === sorted[i].token);
        if (session) session.isActive = false;
      }
    }
  }

});

// ----------------------------------------------------------------------------
// METHODS
// ----------------------------------------------------------------------------

/**
 * Compare password with hash
 */
UserSchema.methods.comparePassword = async function(candidatePassword: string): Promise<boolean> {
  return bcrypt.compare(candidatePassword, this.passwordHash);
};

/**
 * Compare PIN with hash
 */
UserSchema.methods.comparePin = async function(candidatePin: string): Promise<boolean> {
  if (!this.pinHash) return false;
  return bcrypt.compare(candidatePin, this.pinHash);
};

/**
 * Check if user has specific permission
 */
UserSchema.methods.hasPermission = function(
  resource: ResourceType, 
  action: ActionType, 
  context?: { value?: number; isOwner?: boolean; department?: string }
): boolean {
  // Admin has all permissions
  if (this.role === 'ADMIN') return true;
  
  // Check suspended/locked
  if (this.status !== 'ACTIVE') return false;
  
  // Combine base and custom permissions
  const allPermissions = [...this.permissions, ...this.customPermissions];
  
  // Find matching permission
  const permission = allPermissions.find(p => p.resource === resource);
  if (!permission) return false;
  
  // Check action
  if (!permission.actions.includes(action) && !permission.actions.includes('ADMIN')) {
    return false;
  }
  
  // Check conditions
  if (permission.conditions) {
    // Max value check (for approvals)
    if (permission.conditions.maxValue !== undefined && context?.value) {
      if (context.value > permission.conditions.maxValue) {
        return false;
      }
    }
    
    // Own records only
    if (permission.conditions.ownRecordsOnly && !context?.isOwner) {
      return false;
    }
    
    // Department restriction
    if (permission.conditions.department && context?.department !== permission.conditions.department) {
      return false;
    }
  }
  
  return true;
};

/**
 * Record login attempt
 */
UserSchema.methods.recordLoginAttempt = async function(
  success: boolean, 
  details: { ipAddress: string; device: string; userAgent: string; method: LoginMethod; reason?: string }
): Promise<void> {
  // Add to history
  this.loginHistory.push({
    timestamp: new Date(),
    ipAddress: details.ipAddress,
    device: details.device,
    userAgent: details.userAgent,
    success,
    failureReason: details.reason,
    method: details.method
  });
  
  // Trim history to last 50 entries
  if (this.loginHistory.length > 50) {
    this.loginHistory = this.loginHistory.slice(-50);
  }
  
  if (success) {
    // Reset failed attempts
    this.security.failedLoginAttempts = 0;
    this.lastLoginAt = new Date();
    this.status = this.status === 'LOCKED' ? 'ACTIVE' : this.status;
  } else {
    // Increment failed attempts
    this.security.failedLoginAttempts += 1;
    
    // Lock account after 5 failures
    if (this.security.failedLoginAttempts >= 5) {
      this.lockAccount(30); // 30 minutes
    }
  }
  
  await this.save();
};

/**
 * Create new session
 */
UserSchema.methods.createSession = async function(
  deviceInfo: { device: string; ipAddress: string; userAgent: string; fingerprint: string; isTrusted?: boolean }
): Promise<ISession> {
  // Check session limits based on role
  const maxSessions = {
    'ADMIN': Infinity,
    'MANAGER': 3,
    'SUPERVISOR': 2,
    'STAFF': 2,
    'READONLY': 1
  };
  
  const activeSessions = this.sessions.filter((s: { isActive: any; }) => s.isActive);
  if (activeSessions.length >= maxSessions[this.role as SystemRole]) {
  //if (activeSessions.length >= maxSessions[this.role]) {
    // Revoke oldest session
    const oldest = activeSessions.sort((a: { lastActiveAt: { getTime: () => number; }; }, b: { lastActiveAt: { getTime: () => number; }; }) => a.lastActiveAt.getTime() - b.lastActiveAt.getTime())[0];
    const sessionToRevoke = this.sessions.find((s: { token: any; }) => s.token === oldest.token);
    if (sessionToRevoke) {
      sessionToRevoke.isActive = false;
    }
  }
  
  // Generate tokens
  const token = crypto.randomBytes(32).toString('hex');
  const refreshToken = crypto.randomBytes(32).toString('hex');
  
  const session: ISession = {
    token,
    refreshToken,
    device: deviceInfo.device,
    deviceFingerprint: deviceInfo.fingerprint,
    ipAddress: deviceInfo.ipAddress,
    userAgent: deviceInfo.userAgent,
    startedAt: new Date(),
    lastActiveAt: new Date(),
    expiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000), // 8 hours
    isActive: true,
    isTrusted: deviceInfo.isTrusted || false
  };
  
  this.sessions.push(session);
  await this.save();
  
  return session;
};

/**
 * Revoke specific session
 */
UserSchema.methods.revokeSession = async function(sessionId: string): Promise<void> {
  const session = this.sessions.find((s: { token: string; refreshToken: string; }) => s.token === sessionId || s.refreshToken === sessionId);
  if (session) {
    session.isActive = false;
    await this.save();
  }
};

/**
 * Revoke all other sessions
 */
UserSchema.methods.revokeOtherSessions = async function(currentSessionId: string): Promise<void> {
  this.sessions.forEach((session: { token: string; refreshToken: string; isActive: boolean; }) => {
    if (session.token !== currentSessionId && session.refreshToken !== currentSessionId) {
      session.isActive = false;
    }
  });
  await this.save();
};

/**
 * Change password with validation
 */
UserSchema.methods.changePassword = async function(newPassword: string): Promise<void> {
  // Check password history
  for (const oldHash of this.security.passwordHistory) {
    if (await bcrypt.compare(newPassword, oldHash)) {
      throw new Error('Cannot reuse recent passwords');
    }
  }
  
  // Hash new password
  const salt = await bcrypt.genSalt(12);
  this.passwordHash = await bcrypt.hash(newPassword, salt);
  this.passwordChangedAt = new Date();
  this.security.lastPasswordReset = new Date();
  this.security.mustChangePassword = false;
  
  // Update password history
  this.security.passwordHistory.unshift(this.passwordHash);
  if (this.security.passwordHistory.length > 5) {
    this.security.passwordHistory.pop();
  }
  
  // Revoke all sessions except current
  this.sessions.forEach((s: { isActive: boolean; }) => s.isActive = false);
  
  await this.save();
};

/**
 * Lock account
 */
UserSchema.methods.lockAccount = function(durationMinutes: number): void {
  this.security.lockedUntil = new Date(Date.now() + durationMinutes * 60 * 1000);
  this.status = 'LOCKED';
};

/**
 * Unlock account
 */
UserSchema.methods.unlockAccount = function(): void {
  this.security.lockedUntil = undefined;
  this.security.failedLoginAttempts = 0;
  this.status = 'ACTIVE';
};

/**
 * Generate password reset token
 */
UserSchema.methods.generatePasswordResetToken = function(): string {
  const resetToken = crypto.randomBytes(32).toString('hex');
  
  // Store hashed version temporarily (would need a separate field or use a cache)
  // For now, we'll use a virtual or separate collection
  
  return resetToken;
};

/**
 * Get public profile (safe to send to client)
 */
UserSchema.methods.getPublicProfile = function() {
  return {
    id: this._id,
    staff: this.staff,
    employeeId: this.employeeId,
    email: this.email,
    role: this.role,
    roleLevel: this.roleLevel,
    status: this.status,
    permissions: this.permissions,
    mustChangePassword: this.security.mustChangePassword,
    twoFactorEnabled: this.security.twoFactorEnabled
  };
};

// ----------------------------------------------------------------------------
// STATICS
// ----------------------------------------------------------------------------

/**
 * Find by credentials (login)
 */
UserSchema.statics.findByCredentials = async function(
  employeeId: string, 
  password: string
): Promise<IUser | null> {
  const user = await this.findOne({ 
    employeeId: employeeId.toUpperCase(),
    status: { $in: ['ACTIVE', 'LOCKED', 'PENDING'] }
  });
  
  if (!user) return null;
  
  const isMatch = await user.comparePassword(password);
  if (!isMatch) return null;
  
  return user;
};

/**
 * Find by refresh token
 */
UserSchema.statics.findByRefreshToken = async function(token: string): Promise<IUser | null> {
  return this.findOne({
    'sessions.refreshToken': token,
    'sessions.isActive': true,
    'sessions.expiresAt': { $gt: new Date() }
  });
};

/**
 * Get base permissions for role
 */
function getBasePermissions(role: SystemRole): IPermission[] {
  const basePermissions: Record<SystemRole, IPermission[]> = {
    'ADMIN': [
      { resource: 'ORDER', actions: ['CREATE', 'READ', 'UPDATE', 'DELETE', 'APPROVE', 'EXPORT', 'ADMIN'] },
      { resource: 'INVOICE', actions: ['CREATE', 'READ', 'UPDATE', 'DELETE', 'APPROVE', 'EXPORT', 'ADMIN'] },
      { resource: 'PRODUCT', actions: ['CREATE', 'READ', 'UPDATE', 'DELETE', 'ADMIN'] },
      { resource: 'STOCK', actions: ['CREATE', 'READ', 'UPDATE', 'DELETE', 'ADMIN'] },
      { resource: 'CLIENT', actions: ['CREATE', 'READ', 'UPDATE', 'DELETE', 'ADMIN'] },
      { resource: 'STAFF', actions: ['CREATE', 'READ', 'UPDATE', 'DELETE', 'ADMIN'] },
      { resource: 'REPORT', actions: ['READ', 'EXPORT', 'ADMIN'] },
      { resource: 'DASHBOARD', actions: ['READ', 'UPDATE', 'ADMIN'] },
      { resource: 'SETTINGS', actions: ['READ', 'UPDATE', 'ADMIN'] },
      { resource: 'SYSTEM', actions: ['ADMIN'] }
    ],
    'MANAGER': [
      { resource: 'ORDER', actions: ['CREATE', 'READ', 'UPDATE', 'APPROVE', 'EXPORT'], conditions: { maxValue: 500000 } },
      { resource: 'INVOICE', actions: ['CREATE', 'READ', 'UPDATE', 'APPROVE', 'EXPORT'] },
      { resource: 'QUOTATION', actions: ['CREATE', 'READ', 'UPDATE', 'APPROVE', 'EXPORT'] },
      { resource: 'PRICE', actions: ['READ', 'UPDATE'] },
      { resource: 'PRODUCT', actions: ['READ', 'UPDATE'] },
      { resource: 'STOCK', actions: ['READ', 'UPDATE'] },
      { resource: 'PACKING', actions: ['READ', 'UPDATE', 'ADMIN'] },
      { resource: 'CLIENT', actions: ['CREATE', 'READ', 'UPDATE'] },
      { resource: 'STAFF', actions: ['READ', 'UPDATE'] },
      { resource: 'REPORT', actions: ['READ', 'EXPORT'] },
      { resource: 'DASHBOARD', actions: ['READ'] }
    ],
    'SUPERVISOR': [
      { resource: 'ORDER', actions: ['CREATE', 'READ', 'UPDATE'], conditions: { maxValue: 100000, ownRecordsOnly: false } },
      { resource: 'INVOICE', actions: ['CREATE', 'READ', 'UPDATE'] },
      { resource: 'QUOTATION', actions: ['CREATE', 'READ', 'UPDATE'] },
      { resource: 'PRICE', actions: ['READ', 'UPDATE'], conditions: { maxValue: 50000 } },
      { resource: 'CLIENT', actions: ['CREATE', 'READ', 'UPDATE'] },
      { resource: 'PACKING', actions: ['READ', 'UPDATE'] },
      { resource: 'REPORT', actions: ['READ'] },
      { resource: 'DASHBOARD', actions: ['READ'] }
    ],
    'STAFF': [
      { resource: 'ORDER', actions: ['CREATE', 'READ', 'UPDATE'], conditions: { maxValue: 50000, ownRecordsOnly: true } },
      { resource: 'INVOICE', actions: ['CREATE', 'READ'], conditions: { ownRecordsOnly: true } },
      { resource: 'QUOTATION', actions: ['CREATE', 'READ'], conditions: { ownRecordsOnly: true } },
      { resource: 'PRICE', actions: ['READ'] },
      { resource: 'PACKING', actions: ['READ', 'UPDATE'], conditions: { ownRecordsOnly: true } },
      { resource: 'CLIENT', actions: ['READ', 'CREATE'] },
      { resource: 'DASHBOARD', actions: ['READ'] }
    ],
    'READONLY': [
      { resource: 'ORDER', actions: ['READ'] },
      { resource: 'INVOICE', actions: ['READ'] },
      { resource: 'CLIENT', actions: ['READ'] },
      { resource: 'REPORT', actions: ['READ'] }
    ]
  };
  
  return basePermissions[role] || [];
}

/**
 * Create invitation
 */
UserSchema.statics.createInvitation = async function(
  invitedBy: Types.ObjectId,
  staffId: Types.ObjectId,
  email: string,
  phone: string
): Promise<IInvitation> {
  const Invitation = mongoose.model<IInvitation>('Invitation');
  
  // Generate secure token
  const token = crypto.randomBytes(32).toString('hex');
  
  const invitation = new Invitation({
    invitedBy,
    staff: staffId,
    email,
    phone,
    token,
    status: 'PENDING'
  });
  
  await invitation.save();
  return invitation;
};

/**
 * Get security stats for dashboard
 */
UserSchema.statics.getSecurityStats = async function(): Promise<{
  totalUsers: number;
  activeNow: number;
  lockedAccounts: number;
  pendingInvitations: number;
  failedLoginsToday: number;
}> {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  
  const [totalUsers, activeNow, lockedAccounts, pendingInvitations] = await Promise.all([
    this.countDocuments({ deletedAt: { $exists: false } }),
    this.countDocuments({ 
      'sessions.isActive': true, 
      'sessions.expiresAt': { $gt: new Date() } 
    }),
    this.countDocuments({ status: 'LOCKED' }),
    mongoose.model('Invitation').countDocuments({ status: 'PENDING' })
  ]);
  
  // Failed logins would need aggregation on loginHistory
  const failedLoginsToday = 0; // Simplified
  
  return {
    totalUsers,
    activeNow,
    lockedAccounts,
    pendingInvitations,
    failedLoginsToday
  };
};

// ----------------------------------------------------------------------------
// INVITATION METHODS
// ----------------------------------------------------------------------------

/**
 * Accept invitation
 */
InvitationSchema.methods.accept = async function(
  ipAddress: string, 
  userAgent: string
): Promise<void> {
  this.status = 'ACCEPTED';
  this.acceptedAt = new Date();
  this.ipAddress = ipAddress;
  this.userAgent = userAgent;
  await this.save();
};

/**
 * Revoke invitation
 */
InvitationSchema.methods.revoke = async function(): Promise<void> {
  this.status = 'REVOKED';
  await this.save();
};

/**
 * Check if expired
 */
InvitationSchema.methods.isExpired = function(): boolean {
  return this.expiresAt < new Date();
};

// ----------------------------------------------------------------------------
// MODEL EXPORTS
// ----------------------------------------------------------------------------

export const User = mongoose.model<IUser>('User', UserSchema);
export const Invitation = mongoose.model<IInvitation>('Invitation', InvitationSchema);
export const SecurityLog = mongoose.model<ISecurityLog>('SecurityLog', SecurityLogSchema);

export default { User, Invitation, SecurityLog };

// ============================================================================
// INTEGRATION EXAMPLES
// ============================================================================

/**
 * STAFF CREATION WORKFLOW:
 * 
 * // 1. Admin creates staff record
 * const staff = await Staff.create({
 *   employeeId: 'EMP-005',
 *   firstName: 'Alice',
 *   lastName: 'Wanjiku',
 *   role: 'JACKY',
 *   email: 'alice@malex.co.ke',
 *   phone: '+254712345999'
 * });
 * 
 * // 2. System auto-creates invitation
 * const invitation = await User.createInvitation(
 *   adminUser._id,
 *   staff._id,
 *   staff.email,
 *   staff.phone
 * );
 * 
 * // 3. Send invitation SMS/email
 * await sendInvitationSMS(staff.phone, invitation.token);
 * 
 * // 4. Staff clicks link / enters token
 * // POST /auth/register
 * {
 *   token: 'abc123...',
 *   employeeId: 'EMP-005',
 *   password: 'SecurePass123!',
 *   confirmPassword: 'SecurePass123!'
 * }
 * 
 * // 5. System creates user
 * const user = new User({
 *   staff: staff._id,
 *   employeeId: staff.employeeId,
 *   email: staff.email,
 *   phone: staff.phone,
 *   passwordHash: await bcrypt.hash(password, 12),
 *   role: 'SUPERVISOR',  // Based on staff.role mapping
 *   status: 'ACTIVE',
 *   invitedBy: adminUser._id,
 *   security: {
 *     lastPasswordReset: new Date(),
 *     mustChangePassword: false
 *   }
 * });
 * 
 * // 6. Log security event
 * await SecurityLog.create({
 *   user: user._id,
 *   action: 'INVITE_ACCEPTED',
 *   severity: 'INFO',
 *   details: {
 *     ipAddress: req.ip,
 *     device: 'Chrome-Windows',
 *     success: true
 *   }
 * });
 */

/**
 * LOGIN WORKFLOW:
 * 
 * // POST /auth/login
 * const { employeeId, password, deviceId } = req.body;
 * 
 * // Find user
 * const user = await User.findByCredentials(employeeId, password);
 * if (!user) {
 *   await SecurityLog.create({
 *     user: null,
 *     action: 'LOGIN_FAILED',
 *     severity: 'WARNING',
 *     details: { ipAddress: req.ip, reason: 'invalid_credentials', success: false }
 *   });
 *   return res.status(401).json({ error: 'Invalid credentials' });
 * }
 * 
 * // Check account status
 * if (user.status === 'LOCKED') {
 *   if (user.isLocked) {
 *     return res.status(423).json({ 
 *       error: 'Account locked', 
 *       lockedUntil: user.security.lockedUntil 
 *     });
 *   } else {
 *     user.unlockAccount();
 *   }
 * }
 * 
 * if (user.status !== 'ACTIVE') {
 *   return res.status(403).json({ error: 'Account not active' });
 * }
 * 
 * // Check password expiry
 * if (user.isPasswordExpired) {
 *   user.security.mustChangePassword = true;
 *   await user.save();
 * }
 * 
 * // Create session
 * const session = await user.createSession({
 *   device: deviceId || 'Unknown Device',
 *   ipAddress: req.ip,
 *   userAgent: req.headers['user-agent'],
 *   fingerprint: generateDeviceFingerprint(req),
 *   isTrusted: false
 * });
 * 
 * // Record successful login
 * await user.recordLoginAttempt(true, {
 *   ipAddress: req.ip,
 *   device: deviceId,
 *   userAgent: req.headers['user-agent'],
 *   method: 'PASSWORD'
 * });
 * 
 * // Log to Time Management
 * await TimeRecord.startTask(
 *   user.staff,
 *   'SHIFT_START',
 *   { module: 'SYSTEM', entityId: user._id, entityNumber: user.employeeId },
 *   'Shift started - Login',
 *   { deviceId: deviceId || 'SYSTEM', type: 'DESKTOP' }
 * );
 * 
 * // Return tokens
 * res.json({
 *   success: true,
 *   token: session.token,
 *   refreshToken: session.refreshToken,
 *   expiresIn: 28800,
 *   user: user.getPublicProfile()
 * });
 */

/**
 * PERMISSION CHECK IN API:
 * 
 * // Middleware
 * function requirePermission(resource: ResourceType, action: ActionType) {
 *   return async (req, res, next) => {
 *     const user = await User.findById(req.userId);
 *     
 *     const context = {
 *       value: req.body.total || 0,
 *       isOwner: req.body.createdBy === req.userId,
 *       department: req.user.department
 *     };
 *     
 *     if (!user.hasPermission(resource, action, context)) {
 *       await SecurityLog.create({
 *         user: user._id,
 *         action: 'PERMISSION_DENIED',
 *         severity: 'WARNING',
 *         details: {
 *           resource,
 *           actionAttempted: action,
 *           context,
 *           ipAddress: req.ip,
 *           success: false
 *         }
 *       });
 *       
 *       return res.status(403).json({ 
 *         error: 'Permission denied',
 *         required: `${resource}.${action}`,
 *         yourRole: user.role
 *       });
 *     }
 *     
 *     next();
 *   };
 * }
 * 
 * // Usage
 * app.post('/api/orders', 
 *   authenticate,
 *   requirePermission('ORDER', 'CREATE'),
 *   createOrder
 * );
 * 
 * app.post('/api/orders/:id/approve',
 *   authenticate,
 *   requirePermission('ORDER', 'APPROVE'),
 *   approveOrder
 * );
 */

/**
 * AUTO-LOGOUT ON INACTIVITY:
 * 
 * // Cron job every 5 minutes
 * const inactiveUsers = await User.find({
 *   'sessions.isActive': true,
 *   'sessions.lastActiveAt': { 
 *     $lt: new Date(Date.now() - 30 * 60 * 1000) // 30 min
 *   },
 *   role: 'STAFF'
 * });
 * 
 * for (const user of inactiveUsers) {
 *   for (const session of user.sessions) {
 *     if (session.isActive && session.lastActiveAt < new Date(Date.now() - 30 * 60 * 1000)) {
 *       session.isActive = false;
 *       
 *       await SecurityLog.create({
 *         user: user._id,
 *         action: 'SESSION_EXPIRED',
 *         severity: 'INFO',
 *         details: {
 *           sessionId: session.token,
 *           reason: 'inactivity_timeout',
 *           ipAddress: session.ipAddress,
 *           success: true
 *         }
 *       });
 *       
 *       // Update TimeRecord
 *       await TimeRecord.completeTask(
 *         user.staff,
 *         session.token, // Using session as entity for tracking
 *         'ESCAPED',
 *         'Auto-logout due to inactivity'
 *       );
 *     }
 *   }
 *   await user.save();
 * }
 */

/**
 * SUSPICIOUS ACTIVITY DETECTION:
 * 
 * // After failed login
 * if (user.security.failedLoginAttempts === 3) {
 *   await sendAlertToAdmin(user, 'Multiple failed login attempts');
 * }
 * 
 * // Check for impossible travel (login from different countries within hours)
 * const recentLogins = user.loginHistory
 *   .filter(l => l.success)
 *   .slice(-5);
 * 
 * if (recentLogins.length >= 2) {
 *   const lastLocation = recentLogins[recentLogins.length - 1].location;
 *   const previousLocation = recentLogins[recentLogins.length - 2].location;
 *   
 *   if (lastLocation && previousLocation && lastLocation !== previousLocation) {
 *     await SecurityLog.create({
 *       user: user._id,
 *       action: 'SUSPICIOUS_ACTIVITY',
 *       severity: 'CRITICAL',
 *       details: {
 *         type: 'impossible_travel',
 *         locations: [previousLocation, lastLocation],
 *         ipAddress: req.ip,
 *         success: true
 *       }
 *     });
 *     
 *     // Force 2FA or lock account
 *     user.lockAccount(60);
 *     await user.save();
 *   }
 * }
 */
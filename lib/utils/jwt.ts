/**
 * JWT Token Management
 * Handles access and refresh token generation/verification
 */

import jwt from 'jsonwebtoken';

const JWT_SECRET = process.env.JWT_SECRET!;
const JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET!;

export interface TokenPayload {
  userId: string;
  staffId: string;
  employeeId: string;
  role: string;
  roleLevel: number;
  sessionId: string;
}

export interface Tokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

/**
 * Generate access and refresh tokens
 */
export function generateTokens(payload: Omit<TokenPayload, 'sessionId'> & { sessionId?: string }): Tokens {
  const sessionId = payload.sessionId || generateSessionId();
  
  const tokenPayload: TokenPayload = {
    ...payload,
    sessionId
  };

  const accessToken = jwt.sign(tokenPayload, JWT_SECRET, {
    expiresIn: '8h'
  });

  const refreshToken = jwt.sign(
    { userId: payload.userId, sessionId },
    JWT_REFRESH_SECRET,
    { expiresIn: '7d' }
  );

  return {
    accessToken,
    refreshToken,
    expiresIn: 28800 // 8 hours in seconds
  };
}

/**
 * Verify access token
 */
export function verifyAccessToken(token: string): TokenPayload | null {
  try {
    return jwt.verify(token, JWT_SECRET) as TokenPayload;
  } catch {
    return null;
  }
}

/**
 * Verify refresh token
 */
export function verifyRefreshToken(token: string): { userId: string; sessionId: string } | null {
  try {
    return jwt.verify(token, JWT_REFRESH_SECRET) as { userId: string; sessionId: string };
  } catch {
    return null;
  }
}

/**
 * Generate random session ID
 */
function generateSessionId(): string {
  return Math.random().toString(36).substring(2) + Date.now().toString(36);
}

/**
 * Extract token from Authorization header
 */
export function extractTokenFromHeader(header: string | null): string | null {
  if (!header) return null;
  const parts = header.split(' ');
  if (parts.length !== 2 || parts[0] !== 'Bearer') return null;
  return parts[1];
}
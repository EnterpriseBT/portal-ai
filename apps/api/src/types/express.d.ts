import {
  Request as ExpressRequest,
  Response as ExpressResponse,
} from "express";
import type { OrgRole } from "@portalai/core/models";

/**
 * JWT token payload structure from Auth0
 */
export interface JwtPayload {
  /** Subject - typically the user ID */
  sub: string;
  /** Audience - the API identifier */
  aud: string | string[];
  /** Issuer - the Auth0 domain */
  iss: string;
  /** Issued at timestamp */
  iat: number;
  /** Expiration timestamp */
  exp: number;
  /** Granted scopes (space-separated string) */
  scope?: string;
  permissions?: string[];
  /** Any additional custom claims */
  [key: string]: unknown;
}

/**
 * Auth object added by express-oauth2-jwt-bearer middleware
 */
export interface AuthContext {
  payload: JwtPayload;
  header: string;
  token: string;
}

/**
 * Application metadata resolved by getApplicationMetadata middleware
 */
export interface ApplicationMetadata {
  /** Internal user ID resolved from Auth0 subject */
  userId: string;
  organizationId: string;
  /** The caller's roles in the current organization (#620) — the engine unions
   *  their policies. */
  roles: OrgRole[];
}

declare global {
  namespace Express {
    interface Request {
      /** Authentication context populated by express-oauth2-jwt-bearer */
      auth?: AuthContext;
      rawBody?: Buffer; // For webhook signature verification
      /** Application context populated by getApplicationMetadata middleware */
      application?: {
        metadata: ApplicationMetadata;
      };
    }

    interface Response {
      // Add custom response properties here if needed
    }
  }
}

export {};

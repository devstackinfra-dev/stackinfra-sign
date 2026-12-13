export {
  AuthDomainError,
  getAuthenticatedMe,
  loginWithPassword,
  logoutByRawToken,
  registerWithInitialTenant,
  type AuthRequestContext,
  type PublicAuthIdentity,
} from "./auth.service";
export {
  buildLoginRateLimitKey,
  cleanupExpiredRateLimits,
  clearRateLimit,
  consumeLoginAttempt,
} from "./rate-limit.service";
export { loginSchema, registerSchema, type LoginInput, type RegisterInput } from "./schemas";
export {
  createSessionInTx,
  lookupActiveSessionByRawToken,
  revokeSessionInTx,
} from "./session.service";

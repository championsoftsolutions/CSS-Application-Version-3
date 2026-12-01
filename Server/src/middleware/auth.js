const jwt = require('jsonwebtoken');

/**
 * Verifies the Bearer token in Authorization header.
 * Attaches decoded payload to req.user on success.
 * Inactive user enforcement is handled at login time (isactive check)
 * and at session level (admin can delete cssconnections row to kick active sessions).
 */
const authenticate = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  // Primary: Authorization header; Fallback: ?token= query param (for SSE streams)
  const token = (authHeader && authHeader.split(' ')[1])
             || req.query.token
             || null;

  if (!token) {
    return res.status(401).json({ message: 'Access token required.' });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = decoded;
    next();
  } catch (err) {
    const message =
      err.name === 'TokenExpiredError' ? 'Token expired.' : 'Invalid token.';
    return res.status(403).json({ message });
  }
};

/**
 * Role-based guard — use after authenticate().
 * Example: router.delete('/:id', authenticate, authorize('admin'), handler)
 */
const authorize = (...roles) => (req, res, next) => {
  if (!roles.includes(req.user?.role)) {
    return res.status(403).json({ message: 'Insufficient permissions.' });
  }
  next();
};

// css-admin role: the admin token's role is 'superadmin' or 'admin' (authController normalises it).
// css-dev / css-app tokens carry username/userrole and no `role` claim.
const isSuperAdminReq = (req) => String(req.user?.role || '').toLowerCase() === 'superadmin';

/**
 * Superadmin-only guard — use after authenticate().
 * Any other token (css-admin 'admin', css-dev, css-app) gets 403.
 */
const requireSuperAdmin = (req, res, next) => {
  if (!req.user) return res.status(401).json({ message: 'Access token required.' });
  if (!isSuperAdminReq(req))
    return res.status(403).json({ message: 'Only a superadmin can perform this action.' });
  next();
};

/**
 * For endpoints css-dev / css-app also call — use after authenticate().
 * Blocks only css-admin tokens (they carry `role`) that are not superadmin;
 * css-dev / css-app tokens (no `role` claim) pass through unchanged.
 */
const denyCssAdminNonSuperAdmin = (req, res, next) => {
  if (!req.user) return res.status(401).json({ message: 'Access token required.' });
  if (req.user.role != null && !isSuperAdminReq(req))
    return res.status(403).json({ message: 'Only a superadmin can perform this action.' });
  next();
};

module.exports = { authenticate, authorize, isSuperAdminReq, requireSuperAdmin, denyCssAdminNonSuperAdmin };
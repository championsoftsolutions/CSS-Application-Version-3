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

module.exports = { authenticate, authorize };
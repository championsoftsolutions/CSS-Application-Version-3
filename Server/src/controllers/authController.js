const bcrypt = require('bcryptjs');
const jwt    = require('jsonwebtoken');
const db     = require('../config/db');

const signToken = (user) => {
  // Fail with a message the admin can act on, not jsonwebtoken's "secretOrPrivateKey must have a value".
  // (The .env path is logged at startup — it is deliberately not sent to the browser.)
  if (!(process.env.JWT_SECRET || '').trim())
    throw new Error('Server misconfigured: JWT_SECRET is not set in the server .env file. Add it and restart the server.');
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
};

// POST /api/auth/register — disabled, users managed via init.js only
const register = async (_req, res) => {
  res.status(403).json({ message: 'Registration is disabled. Users are managed by the system administrator.' });
};

// POST /api/auth/login
const login = async (req, res, next) => {
  try {
    const { email, password } = req.body;
    if (!email || !password)
      return res.status(400).json({ message: 'email and password are required.' });

    const { rows } = await db.query(
      'SELECT * FROM users WHERE email = $1',
      [email]
    );
    const user = rows[0];
    if (!user)
      return res.status(401).json({ message: 'Invalid credentials.' });

    // Empty/null password in DB → allow login with any password, force change
    const mustSetPassword = !user.password || user.password.trim() === ''
    if (!mustSetPassword) {
      const match = await bcrypt.compare(password, user.password);
      if (!match)
        return res.status(401).json({ message: 'Invalid credentials.' });
    }

    delete user.password;
    // Normalise role — only 'superadmin' stays; everything else → 'admin'
    if (user.role !== 'superadmin') user.role = 'admin'
    const token = signToken(user);
    res.json({ token, user, mustSetPassword });
  } catch (err) { next(err); }
};

// GET /api/auth/me (protected)
const me = async (req, res, next) => {
  try {
    const { rows } = await db.query(
      'SELECT id, name, email, role, created_at FROM users WHERE id = $1',
      [req.user.id]
    );
    if (!rows[0]) return res.status(404).json({ message: 'User not found.' });
    res.json({ user: rows[0] });
  } catch (err) { next(err); }
};

// PUT /api/auth/password  (protected)
const updatePassword = async (req, res, next) => {
  try {
    const { password } = req.body
    if (!password || password.length < 4)
      return res.status(400).json({ message: 'Password must be at least 4 characters.' })
    const hashed = await bcrypt.hash(password, 12)
    await db.query('UPDATE users SET password=$1 WHERE id=$2', [hashed, req.user.id])
    res.json({ success: true, message: 'Password updated.' })
  } catch (err) { next(err) }
}

module.exports = { register, login, me, updatePassword };
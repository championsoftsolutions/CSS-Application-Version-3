const bcrypt = require('bcryptjs');
const db     = require('../config/db');

const SAFE_COLS = 'id, name, email, role, created_at, updated_at';

// GET /api/users
const getAll = async (req, res, next) => {
  try {
    const { rows } = await db.query(`SELECT ${SAFE_COLS} FROM users ORDER BY created_at DESC`);
    res.json({ users: rows });
  } catch (err) {
    next(err);
  }
};

// GET /api/users/:id
const getOne = async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `SELECT ${SAFE_COLS} FROM users WHERE id = $1`,
      [req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ message: 'User not found.' });
    res.json({ user: rows[0] });
  } catch (err) {
    next(err);
  }
};

// PUT /api/users/:id
const update = async (req, res, next) => {
  try {
    const { name, email, password } = req.body;
    const userId = req.params.id;

    // Only allow users to edit themselves (or admins)
    if (req.user.id !== parseInt(userId) && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'Forbidden.' });
    }

    const fields = [];
    const values = [];
    let   idx    = 1;

    if (name)     { fields.push(`name = $${idx++}`);     values.push(name); }
    if (email)    { fields.push(`email = $${idx++}`);    values.push(email); }
    if (password) {
      const hashed = await bcrypt.hash(password, 12);
      fields.push(`password = $${idx++}`);
      values.push(hashed);
    }

    if (!fields.length) {
      return res.status(400).json({ message: 'No fields to update.' });
    }

    values.push(userId);
    const { rows } = await db.query(
      `UPDATE users SET ${fields.join(', ')} WHERE id = $${idx} RETURNING ${SAFE_COLS}`,
      values
    );

    if (!rows[0]) return res.status(404).json({ message: 'User not found.' });
    res.json({ user: rows[0] });
  } catch (err) {
    next(err);
  }
};

// DELETE /api/users/:id  (admin only)
const remove = async (req, res, next) => {
  try {
    const { rowCount } = await db.query(
      'DELETE FROM users WHERE id = $1',
      [req.params.id]
    );
    if (!rowCount) return res.status(404).json({ message: 'User not found.' });
    res.status(204).send();
  } catch (err) {
    next(err);
  }
};

module.exports = { getAll, getOne, update, remove };

/**
 * Central error handler — must be registered LAST in Express.
 */
const errorHandler = (err, req, res, next) => {
  console.error(`[${new Date().toISOString()}] ERROR:`, err);

  // Postgres unique-violation
  if (err.code === '23505') {
    return res.status(409).json({ message: 'Resource already exists.' });
  }

  const status = err.status || err.statusCode || 500;
  const message = err.message || 'Internal server error.';
  res.status(status).json({ message });
};

module.exports = errorHandler;

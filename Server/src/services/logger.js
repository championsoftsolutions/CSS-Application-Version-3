/**
 * Structured Security Logger — DPDP Compliance
 * Logs security events in JSON format for audit trail and SIEM integration.
 *
 * Usage:
 *   const logger = require('./logger')
 *   logger.security('LOGIN_SUCCESS', { username, ip })
 *   logger.dpdp('DATA_ACCESS', { screen, recid, user, fields })
 *   logger.warn('Suspicious activity', { ip, path })
 */

const winston = require('winston')
const path    = require('path')

const LOG_DIR = process.env.LOG_DIR || path.join(process.env.APP_ROOT || process.cwd(), 'logs')

// ── Formatters ────────────────────────────────────────────────────────────────
const jsonFormat = winston.format.combine(
  winston.format.timestamp({ format: 'YYYY-MM-DDTHH:mm:ss.SSSZ' }),
  winston.format.errors({ stack: true }),
  winston.format.json()
)

const consoleFormat = winston.format.combine(
  winston.format.colorize(),
  winston.format.timestamp({ format: 'HH:mm:ss' }),
  winston.format.printf(({ level, message, timestamp, ...meta }) => {
    const extra = Object.keys(meta).length ? ' ' + JSON.stringify(meta) : ''
    return `${timestamp} ${level}: ${message}${extra}`
  })
)

// ── Transports ────────────────────────────────────────────────────────────────
const transports = [
  new winston.transports.Console({ format: consoleFormat }),
]

// File transports only if LOG_DIR is writable
try {
  const fs = require('fs')
  fs.mkdirSync(LOG_DIR, { recursive: true })
  transports.push(
    new winston.transports.File({
      filename: path.join(LOG_DIR, 'app.log'),
      format: jsonFormat,
      maxsize:  10 * 1024 * 1024,  // 10MB
      maxFiles: 10,
      tailable: true,
    }),
    new winston.transports.File({
      filename: path.join(LOG_DIR, 'security.log'),
      format: jsonFormat,
      level: 'warn',
      maxsize:  10 * 1024 * 1024,
      maxFiles: 30,  // keep 30 rotations for 5-year audit
      tailable: true,
    })
  )
} catch (e) {
  console.warn('[logger] Could not create log files:', e.message)
}

const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  transports,
  exitOnError: false,
})

// ── Security event helper ─────────────────────────────────────────────────────
logger.security = (event, meta = {}) => {
  logger.warn(`[SECURITY] ${event}`, { event, ...meta })
}

// ── DPDP event helper ─────────────────────────────────────────────────────────
logger.dpdp = (event, meta = {}) => {
  logger.info(`[DPDP] ${event}`, { event, category: 'dpdp', ...meta })
}

module.exports = logger
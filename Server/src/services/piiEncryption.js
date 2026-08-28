/**
 * PII Field Encryption — AES-256-GCM
 * Used to encrypt sensitive fields before DB storage and decrypt on read.
 *
 * Set DB_ENCRYPT_KEY in .env (32-byte hex):
 *   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
 *
 * Usage:
 *   const { encryptPII, decryptPII, isPIIEncrypted } = require('./piiEncryption')
 *   const encrypted = encryptPII('Aadhaar-1234-5678-9012')
 *   const plain     = decryptPII(encrypted)
 */

const crypto = require('crypto')

const ALGO     = 'aes-256-gcm'
const PREFIX   = 'ENC:'  // marks encrypted values
const KEY_HEX  = process.env.DB_ENCRYPT_KEY || ''

let _key = null
const getKey = () => {
  if (_key) return _key
  if (!KEY_HEX || KEY_HEX.length < 64) {
    console.warn('[PII] DB_ENCRYPT_KEY not set or too short — encryption disabled')
    return null
  }
  _key = Buffer.from(KEY_HEX.slice(0, 64), 'hex')
  return _key
}

/**
 * Encrypt a PII value. Returns PREFIX + base64(iv + tag + ciphertext).
 * Returns original value if encryption key is not configured.
 */
const encryptPII = (plaintext) => {
  if (plaintext === null || plaintext === undefined || plaintext === '') return plaintext
  const key = getKey()
  if (!key) return plaintext  // key not configured — pass through

  const iv         = crypto.randomBytes(12)  // 96-bit IV for GCM
  const cipher     = crypto.createCipheriv(ALGO, key, iv)
  const encrypted  = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()])
  const tag        = cipher.getAuthTag()  // 16-byte auth tag
  const payload    = Buffer.concat([iv, tag, encrypted])
  return PREFIX + payload.toString('base64')
}

/**
 * Decrypt a PII value. Returns original value if not encrypted or key missing.
 */
const decryptPII = (value) => {
  if (!value || !String(value).startsWith(PREFIX)) return value
  const key = getKey()
  if (!key) return value

  try {
    const payload    = Buffer.from(String(value).slice(PREFIX.length), 'base64')
    const iv         = payload.slice(0, 12)
    const tag        = payload.slice(12, 28)
    const ciphertext = payload.slice(28)
    const decipher   = crypto.createDecipheriv(ALGO, key, iv)
    decipher.setAuthTag(tag)
    return decipher.update(ciphertext) + decipher.final('utf8')
  } catch (e) {
    console.error('[PII] Decryption failed:', e.message)
    return value  // return as-is on failure rather than crash
  }
}

const isPIIEncrypted = (value) => String(value || '').startsWith(PREFIX)

module.exports = { encryptPII, decryptPII, isPIIEncrypted }
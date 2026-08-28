const express    = require('express');
const router     = express.Router();
const { register, login, me, updatePassword } = require('../controllers/authController');
const { authenticate }        = require('../middleware/auth');

// Public
router.post('/register', register);
router.post('/login',    login);

// Protected
router.get('/me', authenticate, me);
router.put('/password', authenticate, updatePassword);

module.exports = router;
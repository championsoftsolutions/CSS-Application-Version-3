const express    = require('express');
const router     = express.Router();
const { getAll, getOne, update, remove } = require('../controllers/userController');
const { authenticate, authorize }        = require('../middleware/auth');

// All user routes require a valid JWT
router.use(authenticate);

router.get('/',     authorize('admin'), getAll);  // admin only
router.get('/:id',  getOne);
router.put('/:id',  update);
router.delete('/:id', authorize('admin'), remove); // admin only

module.exports = router;

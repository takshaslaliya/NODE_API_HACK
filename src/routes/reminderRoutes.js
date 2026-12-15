const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth');
const c = require('../controllers/reminderController');

router.use(authMiddleware);

router.get('/', c.list);
router.get('/default-message', c.defaultMessage);
router.post('/outstanding', c.outstanding);
router.post('/', c.create);
router.put('/:id', c.update);
router.delete('/:id', c.remove);
router.post('/:id/send-now', c.sendNow);

module.exports = router;

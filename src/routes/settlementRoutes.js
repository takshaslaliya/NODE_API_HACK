const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth');
const settlementController = require('../controllers/settlementController');

router.use(authMiddleware);

// GET /api/settlement
router.get('/', settlementController.getPersonalSettlement);

// POST /api/settlement/settle
router.post('/settle', settlementController.settleAllWithPerson);

// POST /api/settlement/notify-paid
router.post('/notify-paid', settlementController.notifyPaid);

module.exports = router;

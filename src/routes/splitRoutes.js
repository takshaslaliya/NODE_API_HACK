const express = require('express');
const router = express.Router();
const splitController = require('../controllers/splitController');
const authMiddleware = require('../middleware/auth');

router.use(authMiddleware);

router.post('/calculate-split', splitController.calculateSplit);
router.post('/update-split', splitController.updateSplit);

// Management
router.get('/:id', splitController.getSplitDetails);
router.put('/transaction/:memberId', splitController.updateSplitTransaction);
router.post('/transaction/:memberId/partial-payment', splitController.recordPartialPayment);
router.delete('/:id', splitController.deleteSplit);

module.exports = router;

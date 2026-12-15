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

// Notes per person: GET ?person_phone= (list) or no query (counts per person)
router.get('/notes', settlementController.listNotes);
router.post('/notes', settlementController.addNote);
router.delete('/notes/:id', settlementController.deleteNote);

module.exports = router;

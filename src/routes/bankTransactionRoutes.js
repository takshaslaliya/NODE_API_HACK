const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth');
const c = require('../controllers/bankTransactionController');

router.use(authMiddleware);

router.post('/sync', c.sync);                 // parsed bank SMS from the device
router.get('/summary', c.summary);            // totals (?from=&to=)
router.get('/', c.list);                      // history with filters/search/sort
router.post('/', c.create);                   // manual entry
router.post('/delete-many', c.removeMany);    // { ids: [...], keep_settlement }
router.get('/:id', c.get);
router.put('/:id', c.update);
router.delete('/:id', c.remove);
router.get('/:id/link-candidates', c.linkCandidates);
router.post('/:id/link', c.link);             // { group_member_ids: [...] }
router.delete('/:id/link', c.unlink);
router.post('/:id/personal', c.markPersonal);  // save as personal expense, hide from bank list
router.delete('/:id/review', c.unreview);     // undo personal/settlement review

module.exports = router;

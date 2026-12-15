const Service = require('../services/bankTransactionService');

const handle = (fn, okStatus = 200) => async (req, res) => {
    try {
        const data = await fn(req);
        return res.status(okStatus).json({ success: true, data });
    } catch (error) {
        if (!error.statusCode) console.error('Bank transaction API error:', error);
        return res.status(error.statusCode || 500).json({
            success: false,
            message: error.statusCode ? error.message : 'Internal server error',
        });
    }
};

module.exports = {
    sync: handle(req => Service.syncFromSms(req.user.id, req.body?.transactions)),
    create: handle(req => Service.createManual(req.user.id, req.body || {}), 201),
    list: handle(req => Service.list(req.user.id, req.query)),
    summary: handle(req => Service.summary(req.user.id, req.query)),
    get: handle(req => Service.get(req.user.id, req.params.id)),
    update: handle(req => Service.update(req.user.id, req.params.id, req.body || {})),
    remove: handle(req => Service.remove(req.user.id, req.params.id, { keepSettlement: req.query.keep_settlement === 'true' })),
    removeMany: handle(req => Service.removeMany(req.user.id, req.body?.ids, { keepSettlement: req.body?.keep_settlement === true })),
    markPersonal: handle(req => Service.markPersonal(req.user.id, req.params.id, req.body || {})),
    unreview: handle(req => Service.unreview(req.user.id, req.params.id)),
    linkCandidates: handle(req => Service.linkCandidates(req.user.id, req.params.id)),
    link: handle(req => Service.link(req.user.id, req.params.id, req.body?.group_member_ids)),
    unlink: handle(req => Service.unlink(req.user.id, req.params.id)),
};

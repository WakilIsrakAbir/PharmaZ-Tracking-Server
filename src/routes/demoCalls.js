import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';

import { ApiError, validate } from '../middleware/errors.js';
import { DemoCall, demoCallInput } from '../models/DemoCall.js';
import { allOf } from '../models/shared.js';
import { dayField, dayRange, objectId, pageMeta, pageQuery } from '../utils.js';

// /api/v1/demo-calls: outbound client demo calls & demo-sent tracker.
// Admins and support team only (see app.js).
//
//   GET    /              one page of the demo log (?page= ?limit= ?search= ?demoSent= ?wantsDemo= ?createdBy= ?from= ?to= ?sort=)
//   POST   /              log a new demo call
//   GET    /:id           one demo call
//   PUT    /:id           edit a demo call
//   PATCH  /:id/demo-sent toggle demoSent (true ↔ false)
//   DELETE /:id           delete a demo call

const router = Router();
const idParams = z.object({ id: objectId });

const listQuery = z.object({
  search: z.string().trim().max(80).optional(),
  demoSent: z.enum(['sent', 'not_sent', 'call_again', 'not_interested']).optional(),
  wantsDemo: z.enum(['yes', 'no']).optional(),
  callAgain: z.enum(['yes', 'no']).optional(),
  createdBy: objectId.optional(),
  from: dayField.optional(),
  to: dayField.optional(),
  sort: z
    .enum(['called_desc', 'called_asc', 'name', 'updated'], {
      error: 'Sort must be called_desc, called_asc, name or updated.',
    })
    .default('called_desc'),
  ...pageQuery,
});

const demoSentBody = z.object({
  demoSent: z.boolean({ error: 'demoSent must be true or false.' }),
});

const callAgainBody = z.object({
  callAgain: z.boolean({ error: 'callAgain must be true or false.' }),
});

const SORTS = {
  called_desc: { calledAt: -1, _id: -1 },
  called_asc: { calledAt: 1, _id: 1 },
  name: { pharmacyName: 1, _id: 1 },
  updated: { updatedAt: -1, _id: -1 },
};

const LOGGED_BY = { path: 'createdBy', select: 'name phone' };

// Admins see every demo call; support team sees the ones they logged.
const visibleTo = (user) => (user.role === 'admin' ? {} : { createdBy: user._id });

async function findDemoCall(id, user) {
  const call = await DemoCall.findOne({ _id: id, ...visibleTo(user) });
  if (!call) throw new ApiError(404, "We couldn't find that demo call.");
  return call;
}

router.get('/', validate({ query: listQuery }), async (req, res) => {
  const { search, demoSent, wantsDemo, callAgain, createdBy, from, to, sort, page, limit } = req.valid.query;
  const filter = allOf(
    visibleTo(req.user),
    phoneSearchFilter(search),
    wantsDemo ? { wantsDemo: wantsDemo === 'yes' } : {},
    callAgain ? { callAgain: callAgain === 'yes' } : {},
    createdBy ? { createdBy: new mongoose.Types.ObjectId(createdBy) } : {},
    dayRange('calledAt', from, to),
  );

  const tabFilter =
    demoSent === 'sent'
      ? { demoSent: true }
      : demoSent === 'not_sent'
        ? { wantsDemo: true, demoSent: false, callAgain: false }
        : demoSent === 'call_again'
          ? { callAgain: true }
          : demoSent === 'not_interested'
            ? { wantsDemo: false, callAgain: false }
            : {};
  const demoFilter = demoSent ? allOf(filter, tabFilter) : filter;

  const [calls, perStatus] = await Promise.all([
    DemoCall.find(demoFilter)
      .collation({ locale: 'en', strength: 2 })
      .sort(SORTS[sort])
      .skip((page - 1) * limit)
      .limit(limit)
      .populate(LOGGED_BY),
    DemoCall.aggregate([
      { $match: filter },
      { $group: { _id: { wantsDemo: '$wantsDemo', demoSent: '$demoSent', callAgain: '$callAgain' }, count: { $sum: 1 } } },
    ]),
  ]);

  const counts = { all: 0, sent: 0, not_sent: 0, call_again: 0, not_interested: 0 };
  for (const { _id, count } of perStatus) {
    if (_id.callAgain) counts.call_again += count;
    else if (_id.demoSent) counts.sent += count;
    else if (_id.wantsDemo) counts.not_sent += count;
    else counts.not_interested += count;
    counts.all += count;
  }
  const total = demoSent ? counts[demoSent] : counts.all;
  res.json({ data: calls, meta: { counts, ...pageMeta(req.valid.query, total) } });
});

router.post('/', validate({ body: demoCallInput }), async (req, res) => {
  const { demoSent, calledAt = new Date(), ...values } = req.valid.body;
  assertNotInFuture(calledAt);
  const call = new DemoCall({
    ...values,
    demoSent,
    demoSentAt: demoSent ? new Date() : null,
    calledAt,
    createdBy: req.user._id,
  });
  await call.save();
  res.status(201).json({ data: await call.populate(LOGGED_BY) });
});

router.get('/:id', validate({ params: idParams }), async (req, res) => {
  const call = await findDemoCall(req.valid.params.id, req.user);
  res.json({ data: await call.populate(LOGGED_BY) });
});

router.put('/:id', validate({ params: idParams, body: demoCallInput }), async (req, res) => {
  const call = await findDemoCall(req.valid.params.id, req.user);
  const { demoSent, calledAt = call.calledAt, ...values } = req.valid.body;
  assertNotInFuture(calledAt);

  const wasSent = call.demoSent;
  call.set({ ...values, demoSent, calledAt });
  if (demoSent && !wasSent) call.demoSentAt = new Date();
  if (!demoSent) call.demoSentAt = null;

  await call.save();
  res.json({ data: await call.populate(LOGGED_BY) });
});

router.patch('/:id/demo-sent', validate({ params: idParams, body: demoSentBody }), async (req, res) => {
  const call = await findDemoCall(req.valid.params.id, req.user);
  const { demoSent } = req.valid.body;
  if (demoSent) {
    call.wantsDemo = true;
    if (!call.demoSent) call.demoSentAt = new Date();
    call.demoSent = true;
  } else {
    call.demoSent = false;
    call.demoSentAt = null;
  }
  await call.save();
  res.json({ data: await call.populate(LOGGED_BY) });
});

router.patch('/:id/call-again', validate({ params: idParams, body: callAgainBody }), async (req, res) => {
  const call = await findDemoCall(req.valid.params.id, req.user);
  call.callAgain = req.valid.body.callAgain;
  if (call.callAgain) {
    call.wantsDemo = false;
    call.demoSent = false;
    call.demoSentAt = null;
  }
  await call.save();
  res.json({ data: await call.populate(LOGGED_BY) });
});

router.delete('/:id', validate({ params: idParams }), async (req, res) => {
  const call = await findDemoCall(req.valid.params.id, req.user);
  await call.deleteOne();
  res.status(204).end();
});

export default router;

function assertNotInFuture(calledAt) {
  if (calledAt.getTime() > Date.now() + 60_000) {
    throw ApiError.validation({ calledAt: "The call can't be in the future." });
  }
}

// Partial phone-number search: strips formatting (spaces, dashes, +) and matches any digit substring.
function phoneSearchFilter(search) {
  const trimmed = (search ?? '').trim();
  if (!trimmed) return {};
  let digits = trimmed.replace(/\D/g, '');
  if (!digits) return { _id: null };
  if (digits.startsWith('00')) digits = digits.slice(2);
  return { phone: { $regex: digits.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') } };
}

import mongoose from 'mongoose';
import { z } from 'zod';

import { CALLER_TYPES, CALL_SOURCES, CALL_STATUSES, CALL_STATUS_MESSAGE, objectId, optionalPhone, optionalText, visitEndProblem } from '../utils.js';
import { optionalMoment } from './shared.js';

// One support given to a doctor or a pharmacy that is already live: who called, what the problem is,
// whether it is solved, and who logged it. It comes from one of two places (`source`):
//   'call'   logged in the call log (/support-calls/new)
//   'visit'  written by "Save update" with the Support status, on the dashboard or a details page
// When the doctor or pharmacy is in the database, `record` links the call to it, so the call also
// shows on its details page and in the dashboard panel (and can be updated there).
const supportCallSchema = new mongoose.Schema(
  {
    callerType: { type: String, enum: CALLER_TYPES, default: 'pharmacy', index: true }, // a doctor or a pharmacy
    record: { type: mongoose.Schema.Types.ObjectId, default: null },                    // the Doctor / Pharmacy (callerType says which), or null
    source: { type: String, enum: CALL_SOURCES, default: 'call' },
    callerName: { type: String, trim: true, default: '' },
    phone: { type: String, default: '' },
    problemTitle: { type: String, trim: true, default: '' },
    description: { type: String, default: '' },
    status: { type: String, enum: CALL_STATUSES, default: 'open', index: true },
    resolvedAt: { type: Date, default: null },                                      // when it became resolved
    calledAt: { type: Date, required: true, index: true },                          // when the call came in (the visit started)
    endedAt: { type: Date, default: null },                                         // when it finished (optional)
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true }, // who logged it
  },
  {
    timestamps: true,
    toJSON: { versionKey: false, transform: (doc, { _id, ...call }) => ({ id: String(_id), ...call }) },
  },
);
supportCallSchema.index({ callerType: 1, record: 1, calledAt: -1 }); // the calls of one doctor or pharmacy

export const SupportCall = mongoose.model('SupportCall', supportCallSchema);
SupportCall.searchFields = ['callerName', 'problemTitle']; // (the phone number is searched by its digits too)

// What the form may send. Nothing is required: a call with no details is still a call. (The routes
// also check the finish time when the start is left out: see assertEndAfterStart.)
export const supportCallInput = z
  .object({
    callerType: z.enum(CALLER_TYPES, { error: 'Please say whether a doctor or a pharmacy called.' }).default('pharmacy'),
    record: z.preprocess((value) => (value === '' || value === undefined ? null : value), objectId.nullable()), // picked from the database
    callerName: optionalText(120),
    phone: optionalPhone.transform((value) => value ?? ''),
    problemTitle: optionalText(120),
    description: optionalText(2000),
    status: z.enum(CALL_STATUSES, { error: CALL_STATUS_MESSAGE }).default('open'),
    calledAt: z.coerce.date({ error: 'Please pick when the call came in.' }).optional(), // now, when left out
    endedAt: optionalMoment('Please pick a valid finish time.'),
  })
  .superRefine(checkCallEnd);

// The finish time, when given, is later than the start, on the same day (Dhaka).
export function checkCallEnd({ calledAt, endedAt }, ctx) {
  if (!calledAt || !endedAt) return;
  const problem = visitEndProblem(calledAt, endedAt);
  if (problem) ctx.addIssue({ code: 'custom', path: ['endedAt'], message: problem.replace('end time', 'finish time') });
}

// A change made from a doctor's or pharmacy's page (the Support calls card): only what it shows.
export const supportCallChange = z
  .object({
    problemTitle: optionalText(120).optional(),
    description: optionalText(2000).optional(),
    status: z.enum(CALL_STATUSES, { error: CALL_STATUS_MESSAGE }).optional(),
  })
  .refine((change) => Object.values(change).some((value) => value !== undefined), 'Please send something to change.');

// Resolved remembers when it was resolved; reopening forgets it. A call that was already resolved keeps its moment.
export function setCallStatus(call, status) {
  if (status === 'resolved' && call.status !== 'resolved') call.resolvedAt = new Date();
  if (status === 'open') call.resolvedAt = null;
  call.status = status;
}

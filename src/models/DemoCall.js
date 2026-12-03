import mongoose from 'mongoose';
import { z } from 'zod';

import { optionalText, phoneField, requiredText } from '../utils.js';

// One outbound demo call to a pharmacy: who we called, where they are, whether they want a demo,
// whether the demo has been sent, and which support/admin person logged it.
const demoCallSchema = new mongoose.Schema(
  {
    pharmacyName: { type: String, required: true, trim: true },
    phone: { type: String, required: true },
    location: { type: String, required: true, trim: true },
    wantsDemo: { type: Boolean, default: true, index: true },
    demoSent: { type: Boolean, default: false, index: true },
    demoSentAt: { type: Date, default: null },
    notes: { type: String, default: '' },
    calledAt: { type: Date, required: true, index: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
  },
  {
    timestamps: true,
    toJSON: { versionKey: false, transform: (doc, { _id, ...call }) => ({ id: String(_id), ...call }) },
  },
);

export const DemoCall = mongoose.model('DemoCall', demoCallSchema);
DemoCall.searchFields = ['pharmacyName', 'location', 'notes'];

export const demoCallInput = z
  .object({
    pharmacyName: requiredText('Please enter the pharmacy name.'),
    phone: phoneField,
    location: requiredText('Please enter the pharmacy location.', 200),
    wantsDemo: z.boolean().default(true),
    demoSent: z.boolean().default(false),
    notes: optionalText(2000),
    calledAt: z.coerce.date({ error: 'Please pick when the call was made.' }).optional(),
  })
  .transform((data) => ({
    ...data,
    // If the client doesn't want a demo, demoSent is always false.
    demoSent: data.wantsDemo ? data.demoSent : false,
  }));

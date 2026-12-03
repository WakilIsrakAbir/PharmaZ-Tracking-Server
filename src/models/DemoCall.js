import mongoose from 'mongoose';
import { z } from 'zod';

import { optionalEmail, optionalPhone, optionalText } from '../utils.js';

// One outbound demo call to a pharmacy: who we called, where they are, whether they want a demo,
// whether the demo has been sent, and which support/admin person logged it.
const demoCallSchema = new mongoose.Schema(
  {
    pharmacyName: { type: String, default: '', trim: true },
    personName: { type: String, default: '', trim: true },
    phone: { type: String, default: null },
    email: { type: String, default: '', trim: true, lowercase: true },
    location: { type: String, default: '', trim: true },
    wantsDemo: { type: Boolean, default: true, index: true },
    demoSent: { type: Boolean, default: false, index: true },
    callAgain: { type: Boolean, default: false, index: true },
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
DemoCall.searchFields = ['pharmacyName', 'personName', 'email', 'location', 'notes'];

export const demoCallInput = z
  .object({
    pharmacyName: optionalText(120),
    personName: optionalText(120),
    phone: optionalPhone,
    email: optionalEmail,
    location: optionalText(200),
    wantsDemo: z.boolean().default(true),
    demoSent: z.boolean().default(false),
    callAgain: z.boolean().default(false),
    notes: optionalText(2000),
    calledAt: z.coerce.date({ error: 'Please pick when the call was made.' }).optional(),
  })
  .transform((data) => ({
    ...data,
    // If callAgain is selected or the client doesn't want a demo, wantsDemo/demoSent are false.
    wantsDemo: data.callAgain ? false : data.wantsDemo,
    demoSent: data.callAgain || !data.wantsDemo ? false : data.demoSent,
  }));

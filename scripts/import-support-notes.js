// One-off: the support given before 11 Dec 2026 was written as the note of a Support update in a
// doctor's or pharmacy's history. This turns each such note into a support call, as a Support update
// does now: the note becomes the call's problem, the call is Resolved, linked to the record and to
// its history line, logged by whoever made the update, at the visit's time.
//
//   npm run import:support-notes                 analysis only, changes nothing (a dry run)
//   npm run import:support-notes -- --apply      does it, and saves what it did in scripts/backups/
//   npm run import:support-notes -- --undo <file>  takes back what that run did (deletes its calls)
//
// Safe to run more than once: a history line that already has a support call is skipped. The notes
// stay in the history as they were (the history shows the call in their place; see StatusCard.jsx).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';

import { connectDB } from '../src/config.js';
import { Doctor } from '../src/models/Doctor.js';
import { Pharmacy } from '../src/models/Pharmacy.js';
import { SupportCall } from '../src/models/SupportCall.js';
import { isAssignmentLine } from '../src/models/shared.js';
import { dhakaDay } from '../src/utils.js';

const args = process.argv.slice(2);
const mode = args.includes('--undo') ? 'undo' : args.includes('--apply') ? 'apply' : 'dry-run';
const BACKUPS = fileURLToPath(new URL('./backups/', import.meta.url));
const MODELS = { pharmacy: Pharmacy, doctor: Doctor };
const AUTO_NOTES = new Set(['Form submitted', 'Form updated']); // written by the API, not typed
const TITLE_MAX = 120;

await connectDB();
try {
  if (mode === 'undo') await undo(args[args.indexOf('--undo') + 1]);
  else await importNotes(mode === 'apply');
} finally {
  await mongoose.disconnect();
}

async function importNotes(apply) {
  console.log(apply ? '\n=== Importing support notes ===\n' : '\n=== Dry run: nothing is changed (add --apply to do it) ===\n');
  const plan = [];
  const stats = { records: 0, supportLines: 0, linked: 0, noNote: 0, toImport: 0 };

  for (const [type, Model] of Object.entries(MODELS)) {
    const records = await Model.find({ 'history.status': 'support' }).select('name phone history').lean();
    for (const record of records) {
      let counted = false;
      record.history.forEach((entry, index) => {
        if (entry.status !== 'support' || isAssignmentLine(entry, record.history[index - 1])) return;
        stats.supportLines += 1;
        if (entry.supportCall) return void (stats.linked += 1);
        const note = (entry.note ?? '').replace(/\s+/g, ' ').trim();
        if (!note || AUTO_NOTES.has(note)) return void (stats.noNote += 1);
        if (!counted) stats.records += counted = 1;
        stats.toImport += 1;
        plan.push({ type, record, entry, note });
      });
    }
  }

  // Calls already in the log on the same day for the same caller (by phone or name): maybe the same support twice.
  const maybeTwice = [];
  for (const item of plan) {
    const day = dhakaDay(item.entry.visitDate);
    const start = new Date(`${day}T00:00:00+06:00`);
    const same = await SupportCall.find({
      calledAt: { $gte: start, $lt: new Date(start.getTime() + 86_400_000) },
      $or: [...(item.record.phone ? [{ phone: item.record.phone }] : []), ...(item.record.name ? [{ callerName: item.record.name }] : [])],
    })
      .collation({ locale: 'en', strength: 2 })
      .select('problemTitle')
      .lean();
    if (same.length) maybeTwice.push(`${item.record.name || '(no name)'} · ${day}: "${short(item.note)}" ↔ already logged "${short(same[0].problemTitle)}"`);
  }

  console.log(`Support lines in the history: ${stats.supportLines} (on ${stats.records} doctors / pharmacies with a note to import)`);
  console.log(`  already a support call:     ${stats.linked}`);
  console.log(`  no typed note (skipped):    ${stats.noNote}`);
  console.log(`  → support calls to create:  ${stats.toImport} (all Resolved)\n`);
  for (const { type, record, entry, note } of plan) {
    console.log(`  ${dhakaDay(entry.visitDate)}  ${type.padEnd(8)}  ${(record.name || '(no name)').padEnd(30).slice(0, 30)}  ${short(note, 70)}`);
  }
  if (maybeTwice.length) {
    console.log(`\nAlready in the call log on the same day (check for doubles; they are imported anyway):`);
    maybeTwice.forEach((line) => console.log(`  ${line}`));
  }
  if (!apply || plan.length === 0) return;

  const done = [];
  for (const { type, record, entry, note } of plan) {
    const { problemTitle, description } = splitNote(note);
    const call = new SupportCall({
      callerType: type,
      record: record._id,
      source: 'visit',
      callerName: record.name ?? '',
      phone: record.phone ?? '',
      problemTitle,
      description,
      status: 'resolved',
      resolvedAt: entry.at ?? entry.visitDate,
      calledAt: entry.visitDate,
      endedAt: entry.visitEndDate ?? null,
      createdBy: entry.by ?? null,
    });
    await call.validate();
    // Dated when the update was made, not today; straight into the collection so the dates stay.
    const at = entry.at ?? entry.visitDate;
    await SupportCall.collection.insertOne({ ...call.toObject(), createdAt: at, updatedAt: at });
    // Link the history line (found by when it was made), without touching the record's updatedAt.
    const linked = await MODELS[type].collection.updateOne(
      { _id: record._id, history: { $elemMatch: { at: entry.at, supportCall: { $in: [null] } } } },
      { $set: { 'history.$[line].supportCall': call._id } },
      { arrayFilters: [{ 'line.at': entry.at, 'line.supportCall': { $in: [null] } }] },
    );
    if (linked.modifiedCount !== 1) {
      await SupportCall.collection.deleteOne({ _id: call._id }); // the line changed meanwhile: leave it
      console.log(`  ! skipped (history changed meanwhile): ${record.name} ${dhakaDay(entry.visitDate)}`);
      continue;
    }
    done.push({ type, record: String(record._id), at: entry.at, call: String(call._id) });
  }

  mkdirSync(BACKUPS, { recursive: true });
  const file = path.join(BACKUPS, `support-notes-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(file, JSON.stringify({ importedAt: new Date(), calls: done }, null, 2));
  console.log(`\n✓ Created ${done.length} support calls and linked them to their history lines.`);
  console.log(`  To take it back: npm run import:support-notes -- --undo "${file}"`);
}

async function undo(file) {
  if (!file) throw new Error('Say which run to take back: --undo scripts/backups/support-notes-….json');
  const { calls } = JSON.parse(readFileSync(file, 'utf8'));
  let removed = 0;
  for (const { type, record, at, call } of calls) {
    const id = new mongoose.Types.ObjectId(call);
    await MODELS[type].collection.updateOne(
      { _id: new mongoose.Types.ObjectId(record) },
      { $set: { 'history.$[line].supportCall': null } },
      { arrayFilters: [{ 'line.at': new Date(at), 'line.supportCall': id }] },
    );
    removed += (await SupportCall.collection.deleteOne({ _id: id })).deletedCount;
  }
  console.log(`✓ Took back ${removed} of ${calls.length} support calls (and their history links).`);
}

// The note becomes the problem. A long one is cut at a word for the problem and kept whole as the description.
function splitNote(note) {
  if (note.length <= TITLE_MAX) return { problemTitle: note, description: '' };
  const cut = note.slice(0, TITLE_MAX - 1);
  return { problemTitle: `${cut.slice(0, cut.lastIndexOf(' ') > 60 ? cut.lastIndexOf(' ') : cut.length)}…`, description: note };
}

function short(text = '', max = 50) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

import { Router } from 'express';
import { db, tx } from './db.js';
import { isMaster, isExternal } from './access.js';

// Reem's own modules: a screen a person only gets once the master ticks it on their
// People profile (module_access). The master has them all. Nothing else is asked of the
// person - no HR link, no building to be put in charge of - a tick is the whole of it.
//
// Not the saifsys modules (server/saifsys/index.js), which decide what a person's agents
// may look up in saifsys. To add a module: a line here, its routes behind needsModule(key),
// and its row in the client's settings menu.
//
// everyone: a screen that was everybody's before it became a module. Whoever already had
// an account on the day it became one keeps it (giveToEveryoneOnce); the master unticks
// it from there. A person added afterwards starts with nothing, like any other module.
//
// A module is the screen and what only the screen does. What a chat needs of the same
// data - opening a file an agent quoted, approving an email an agent drafted - stays open
// to everyone, or taking Shelf or Email from a person would break their chats.
//
// In the order of the settings menu.

export const MODULES = [
  { key: 'shelf', label: 'Shelf', about: 'Their files and the ones shared with them: upload, sort, search and open.', everyone: true },
  { key: 'todos', label: 'To-do', about: 'Their to-do list and the things that come back, with reminders.', everyone: true },
  { key: 'translate', label: 'Live Translator', about: 'Two people, two languages, one phone.', everyone: true },
  { key: 'meetings', label: 'Meetings', about: 'Record a meeting and get who said what, with a summary.', everyone: true },
  { key: 'transcribe', label: 'Transcribe', about: 'Turn a recording or an audio file into text.', everyone: true },
  // company: the company's own work, never given to an external person (access.js).
  { key: 'renewals', label: 'Lease renewals', about: 'See the leases ending in the next 120 days, live from saifsys, with a link to the DLD Rental Index.', company: true },
  { key: 'buildings_3d', label: '3D Buildings', about: 'Every saifsys building in 3D, floor by floor, each unit coloured by occupied, ending soon, vacant or under maintenance, with its tenant and rent on a tap.', company: true },
  { key: 'notices', label: 'Tenant notices', about: 'Report something at a unit in a chat with Reem, with a photo. Reem writes the notice; it is emailed to the tenant when they tap Send.', company: true },
  { key: 'document_renewals', label: 'Document Renewals', about: 'Employee and company documents (visas, contracts, trade licences, insurance): see them, get their expiry alerts, and renew or end employee contracts with approvals and the PRO.', company: true },
  { key: 'duties', label: 'My responsibilities', about: 'See what they look after, as you have written it.', everyone: true, company: true },
  // company: for the master and the people they tick, never an external person (for now).
  { key: 'diary', label: 'Diary', about: 'Their own notebook: write notes and draw with a pen to explain, kept to read back later. Private to them.', company: true },
  { key: 'drawing', label: 'Drawing', about: 'A plain pad to draw on: save a drawing under a name to open again later, or download it as a picture or a PDF. Private to them.', company: true },
  // Each person's own proactive agents (server/myAgents.js): never the master's chat agents or Autonomous Agents.
  // masterChooses: its 4 chat tools stay out of the boss's chat until he switches it on for himself.
  { key: 'my_agents', label: 'My agents', about: 'Their own agents that work in the background: each has a job and rules (any time, any repeat, or when something happens), keeps a notebook, and buzzes them when something needs them. Made from chat. Emails wait for their OK unless a rule says otherwise. Each agent has a monthly budget.', company: true, masterChooses: true },
  // One goal with steps, followed to the end (server/workflows.js). Only its maker sees it, and the text says so to the master.
  { key: 'workflows', label: 'Workflows', about: 'Follow a goal step by step until it is finished, in any order, with dates, notes, files, reminders and emails they send themselves. Private: nobody else sees what is inside, the master included.', company: true },
  // A building project's money (server/projectMoney.js): contractors, bills, payments, milestones, LPOs.
  // Everyone who holds it sees and records all of it, so it goes only to the few who handle the money.
  { key: 'project_money', label: 'Projects', about: 'Any project with money in it (a building job, maintenance, a fit-out, a supplier): its contracts, bills, payments and what each one paid, milestones and LPOs, recorded by telling Reem or sending the file, saved with one tap, and seen on the project\'s page with what does not add up. They see every project.', company: true },
  // Apps people make by talking to Reem (server/miniApps.js). The maker shares one with chosen people;
  // the master sees every app's dashboard and data, read only.
  { key: 'mini_apps', label: 'Mini apps', about: 'Make their own small apps by talking to Reem (a material request, a construction tracker, a case tracker): their data, steps by role, a live dashboard, reminders and automations. They share an app with the people who use it; only its maker changes how it works. You see every app\'s dashboard and data.', company: true },
  // What the WhatsApp observer sent in (server/observer.js): every chat it collects, read only.
  { key: 'whatsapp_inbox', label: 'WhatsApp inbox', about: 'The messages guests send to the ARS WhatsApp number: read them, reply, and set the automatic reply, the rent assistant, its apartments and its words. They see every chat.', company: true },
  { key: 'whatsapp_observer', label: 'WhatsApp observer', about: 'Read the WhatsApp chats the observer collects: every chat, its messages, photos, voice notes and files. Read only. They see all the chats, not just their own.', company: true },
  { key: 'memory', label: 'Memory', about: 'See and remove what Reem remembers about them.', everyone: true },
  { key: 'email', label: 'Email', about: 'Connect their own mailbox and see what Reem has sent from it.', everyone: true },
  { key: 'claude_mail', label: 'Email in Claude.ai', about: 'Connect their own work mailbox (the one under Email) to their Claude.ai, so Claude can read, search and send their mail. Each person gets a private link.', company: true },
  // Not a screen: what a chat does on websites (server/browser/), plus their logins in Settings → Browser.
  { key: 'browser', label: 'Browser', about: 'Reem opens websites and does the job for them (logs in with their saved login, fills forms, downloads) while they watch, and asks before anything is submitted, paid, sent or deleted.', company: true },
  // Not a screen: what a chat does with /explain, /breakdown and /explore (server/pictures.js).
  { key: 'pictures', label: 'Pictures', about: 'Start a chat message with /explain, /breakdown or /explore and Reem draws it as a picture. Each picture is paid for.' },
  // Not a screen: a Dropbox link pasted in a chat is priced, then saved to the Shelf (server/dropbox.js).
  // Given per person: reading a big folder of scans is paid for.
  { key: 'dropbox', label: 'Dropbox links', about: 'Paste a Dropbox link in a chat: Reem says what is in it and what reading it costs, then saves every file to their Shelf (into the right case) once they say yes.' },
  // Not a screen either: what a chat does once a case is named in it (server/caseFocus.js).
  // masterChooses: the one the master has only when he switches it on for himself. The boss
  // never wanted case mode, and it showed only when Reem guessed a case wrongly (2026-11-30).
  { key: 'case_focus', label: 'Primary case', about: 'The first case named in a chat becomes its main case; other cases mentioned later are kept apart as references.', everyone: true, masterChooses: true },
];
const KEYS = MODULES.map((m) => m.key);
const MASTER_CHOOSES = new Set(MODULES.filter((m) => m.masterChooses).map((m) => m.key));
export const COMPANY_MODULES = MODULES.filter((m) => m.company).map((m) => m.key);
const COMPANY = new Set(COMPANY_MODULES);
const bad = (message, status) => Object.assign(new Error(message), { status });

// ---------- who has which module ----------

/**
 * The module keys this user holds. A company tick left from before someone was made
 * external counts for nothing while they are external.
 */
export async function userModules(user) {
  const rows = await db.prepare('SELECT module FROM module_access WHERE user_id = ?').all(user.id);
  const have = new Set(rows.map((r) => r.module));
  if (isMaster(user)) return KEYS.filter((k) => !MASTER_CHOOSES.has(k) || have.has(k));
  return KEYS.filter((k) => have.has(k) && !(isExternal(user) && COMPANY.has(k)));
}

/** Every module, and whether this person has it: for their People profile. */
export async function listModuleAccess(userId) {
  const target = await db.prepare('SELECT id, role, external FROM users WHERE id = ?').get(Number(userId) || 0);
  if (!target) throw bad('User not found', 404);
  const have = new Set(await userModules(target));
  const external = isExternal(target);
  return {
    master: isMaster(target),
    external,
    modules: MODULES.filter((m) => !(external && m.company))
      .map((m) => ({ key: m.key, label: m.label, about: m.about, on: have.has(m.key), ...(isMaster(target) && m.masterChooses && { choosable: true }) })),
  };
}

/** Replaces the person's whole set, so the caller sends the end state. Returns how many are kept. */
export async function setModuleAccess(userId, wanted) {
  const target = await db.prepare('SELECT id, role, external FROM users WHERE id = ?').get(Number(userId) || 0);
  if (!target) throw bad('User not found', 404);
  let keys = [...new Set(Array.isArray(wanted) ? wanted : [])];
  const unknown = keys.find((k) => !KEYS.includes(k));
  if (unknown) throw bad(`Unknown module: ${unknown}`, 400);
  // The master has every other module anyway: only his own switches are kept.
  if (isMaster(target)) keys = keys.filter((k) => MASTER_CHOOSES.has(k));
  const refused = isExternal(target) && keys.find((k) => COMPANY.has(k));
  if (refused) throw bad(`${MODULES.find((m) => m.key === refused).label} is the company's own work, and this person is external`, 400);
  await tx(async () => {
    await db.prepare('DELETE FROM module_access WHERE user_id = ?').run(target.id);
    const ins = db.prepare('INSERT INTO module_access (user_id, module) VALUES (?, ?)');
    for (const k of keys) await ins.run(target.id, k);
  });
  return keys.length;
}

// ---------- one module, everybody at once (People → Modules) ----------
//
// "Everybody" is the staff: never the master (who has every module anyway) and never an
// external person, so a tap here cannot hand a company screen to someone outside it, and
// "Take from all" leaves an external person's private modules alone.

const STAFF = "role <> 'master' AND NOT external";

/** Every module, how many of the staff have it, and whether new people start with it. */
export async function moduleOverview() {
  const { n } = await db.prepare(`SELECT COUNT(*)::int AS n FROM users WHERE ${STAFF}`).get();
  const counts = await db.prepare(
    `SELECT a.module, COUNT(*)::int AS n FROM module_access a JOIN users u ON u.id = a.user_id WHERE ${STAFF.replace(/role|external/g, (w) => `u.${w}`)} GROUP BY a.module`
  ).all();
  const have = new Map(counts.map((r) => [r.module, r.n]));
  const defaults = new Set((await db.prepare('SELECT module FROM module_defaults').all()).map((r) => r.module));
  return {
    staff: n,
    modules: MODULES.map((m) => ({ key: m.key, label: m.label, about: m.about, have: have.get(m.key) || 0, newPeople: defaults.has(m.key) })),
  };
}

/** Gives the module to all the staff, or takes it from all of them. Returns how many have it now. */
export async function setModuleForAll(key, on) {
  if (!KEYS.includes(key)) throw bad(`Unknown module: ${key}`, 400);
  if (on) {
    await db.prepare(`INSERT INTO module_access (user_id, module) SELECT id, ? FROM users WHERE ${STAFF} ON CONFLICT DO NOTHING`).run(key);
  } else {
    await db.prepare(`DELETE FROM module_access WHERE module = ? AND user_id IN (SELECT id FROM users WHERE ${STAFF})`).run(key);
  }
  return (await moduleOverview()).modules.find((m) => m.key === key).have;
}

/** Whether a person added from now on starts with this module. Nobody who is already here changes. */
export async function setModuleForNewPeople(key, on) {
  if (!KEYS.includes(key)) throw bad(`Unknown module: ${key}`, 400);
  if (on) await db.prepare('INSERT INTO module_defaults (module) VALUES (?) ON CONFLICT DO NOTHING').run(key);
  else await db.prepare('DELETE FROM module_defaults WHERE module = ?').run(key);
  return !!on;
}

/** A new account gets the modules the master marked for new people. Accounts start as staff, never external. */
export async function giveNewPersonModules(userId) {
  const keys = (await db.prepare('SELECT module FROM module_defaults').all()).map((r) => r.module).filter((k) => KEYS.includes(k));
  const ins = db.prepare('INSERT INTO module_access (user_id, module) VALUES (?, ?) ON CONFLICT DO NOTHING');
  for (const k of keys) await ins.run(userId, k);
  return keys;
}

/** Refuses anyone who does not hold this module. Put it in front of the module's routes. */
export const needsModule = (key) => (req, res, next) => {
  userModules(req.user).then((have) => (have.includes(key) ? next() : res.status(403).json({ error: 'You do not have this module' })), next);
};

/** The same, except for the requests open(req) lets through: the ones a chat makes too. */
export const needsModuleUnless = (key, open) => (req, res, next) => (open(req) ? next() : needsModule(key)(req, res, next));

/**
 * Run at start-up. A screen that has just become a module is given, once, to everyone who
 * has an account at that moment; module_rollouts remembers that it was done, so a tick the
 * master has since taken away is not put back by the next restart. Returns what it gave.
 */
export async function giveToEveryoneOnce() {
  const done = new Set((await db.prepare('SELECT module FROM module_rollouts').all()).map((r) => r.module));
  const due = MODULES.filter((m) => m.everyone && !done.has(m.key)).map((m) => m.key);
  await tx(async () => {
    for (const key of due) {
      await db.prepare('INSERT INTO module_access (user_id, module) SELECT id, ? FROM users ON CONFLICT DO NOTHING').run(key);
      await db.prepare('INSERT INTO module_rollouts (module) VALUES (?)').run(key);
    }
  });
  return due;
}

// ---------- routes ----------

export const moduleRoutes = Router();

// For the menu: which module screens to offer this person.
moduleRoutes.get('/me', (req, res, next) => {
  userModules(req.user).then((modules) => res.json({ modules }), next);
});

import { Router } from 'express';
import { config } from '../config/env.js';
import { requireRole, requireUser, ROLES, signToken } from '../middleware/auth.js';
import { audit, Flow, Operator, Run, User } from '../models/index.js';
import { HttpError } from '../utils/util.js';
import { notify } from '../services/notify.js';
import { settings } from '../services/settings.js';
import { addedLanguages, allLanguages } from '../utils/languages.js';
import { externalSignIn } from '../services/integrations.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+$/;
const MIN_PASSWORD = 8;


const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;
/** A User ID: 3-32 characters, lower-case letters, digits, ".", "_", "-" (starting with a letter or digit). */
function checkUsername(v) {
  const u = String(v || '').toLowerCase().trim();
  if (!USERNAME_RE.test(u)) throw new HttpError(400, 'User ID: 3-32 characters, letters, digits, ".", "_" or "-"');
  return u;
}
/** A free User ID made from an email's local part (existing accounts, users added without one). */
export async function usernameFrom(email) {
  const base = (String(email).split('@')[0].toLowerCase().replace(/[^a-z0-9._-]+/g, '').replace(/^[._-]+/, '') || 'user').padEnd(3, '0').slice(0, 28);
  for (let i = 0; ; i += 1) {
    const u = i ? `${base}${i + 1}` : base;
    if (!(await User.exists({ username: u }))) return u;
  }
}

function checkPassword(pw, min = MIN_PASSWORD) {
  if (String(pw || '').length < min) throw new HttpError(400, `the password must have at least ${min} characters`);
  return String(pw);
}

/** Public: login. Everything else in this router requires a session. */
export const publicAuth = Router();

publicAuth.post('/auth/login', async (req, res) => {
  // sign in with the User ID or the email
  const login = String(req.body?.login ?? req.body?.email ?? '').toLowerCase().trim();
  const password = String(req.body?.password || '');
  let user = login ? await User.findOne(login.includes('@') ? { email: login } : { username: login }) : null;
  if (!user || !(await user.checkPassword(password))) user = await externalSignIn(login, password); // Settings → Accounts: only accounts a source made, or new people
  if (!user) throw new HttpError(401, 'wrong User ID, email or password');
  if (user.pending) throw new HttpError(403, 'your account is waiting for an admin to approve it');
  if (user.disabled) throw new HttpError(401, 'this account is disabled: ask an admin');
  res.json({ token: signToken(user), user: { email: user.email, username: user.username, name: user.name, role: user.role } });
});

/** What the sign-in page offers. */
publicAuth.get('/auth/options', async (req, res) => {
  const s = await settings();
  res.json({ register: s.allow_registration, password_min_length: s.password_min_length, search_memory_minutes: s.search_memory_minutes, timezone: s.timezone, default_language: s.default_language, date_format: s.date_format,
    // languages added in the app (Admin → Settings → Translation): the language menus offer them too
    languages: (await addedLanguages()).map(({ code, label }) => ({ code, label })),
    login_page: s.login_page, branding: s.branding,
    // where runs write when their flow names no work storage (the editor shows it to everyone, not only admins)
    default_work_storage: s.default_work_storage || config.runRootBackend });
});
/** The password length rule in effect (Admin → Settings). */
const minPassword = async () => (await settings()).password_min_length;

/** Ask for an account: it stays pending (cannot sign in) until an admin approves it and chooses its role. */
publicAuth.post('/auth/register', async (req, res) => {
  if (!(await settings()).allow_registration) throw new HttpError(403, 'registration is off: ask an admin for an account');
  const email = String(req.body?.email || '').toLowerCase().trim();
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'enter a valid email address');
  const name = String(req.body?.name || '').trim().slice(0, 120);
  if (!name) throw new HttpError(400, 'enter your name');
  const password = checkPassword(req.body?.password, await minPassword());
  const username = checkUsername(req.body?.username);
  if (await User.exists({ email })) throw new HttpError(409, 'this email already has an account (or a request): sign in, or ask an admin');
  if (await User.exists({ username })) throw new HttpError(409, `the User ID "${username}" is taken: choose another`);
  await User.collection.insertOne({ email, username, name, role: 'viewer', password: await User.hashPassword(password), pending: true, disabled: true,
    created_at: new Date(), updated_at: new Date() });
  await audit(email, 'user.register', email);
  notify('user.registered', `${username} asked for an account: approve or reject it under Admin → Users`, { email, username, path: '/admin/users' });
  res.json({ ok: true });
});

const r = Router();

r.get('/auth/me', async (req, res) => {
  const u = await User.findOne({ email: req.user.email }).select('-password').lean();
  res.json({ ...req.user, must_change_password: Boolean(u?.must_change_password), created_at: u?.created_at ?? null, language: u?.language ?? null,
    theme: u?.theme || 'system', date_format: u?.date_format || 'default' });
});

/** Change your own name. */
r.patch('/auth/me', async (req, res) => {
  const b = req.body || {};
  const set = { updated_at: new Date(), updated_by: req.user.email };
  if ('name' in b) set.name = String(b.name ?? '').trim().slice(0, 120);
  if ('language' in b) {
    const all = await allLanguages();
    if (!all.includes(b.language)) throw new HttpError(400, `language must be one of ${all.join(', ')}`);
    set.language = b.language;
  }
  if ('theme' in b) { // Account → Preferences: Light, Indigo, Dark or Match my browser
    if (!['system', 'light', 'indigo', 'dark'].includes(b.theme)) throw new HttpError(400, 'theme must be system, light, indigo or dark');
    set.theme = b.theme;
  }
  if ('date_format' in b) { // Account → Preferences: 'default' = the admin's choice
    if (!['default', ...['dots', 'iso', 'slash', 'dmy', 'mdy']].includes(b.date_format)) throw new HttpError(400, 'unknown date format');
    set.date_format = b.date_format;
  }
  // show_catalog: gone (the data catalog is always shown); an older client sending it is ignored
  await User.collection.updateOne({ email: req.user.email }, { $set: set });
  res.json({ ...req.user, ...set });
});

/** Your account page: what you own and your latest runs. */
r.get('/auth/me/summary', async (req, res) => {
  const email = req.user.email;
  const [flows, operators, runs] = await Promise.all([
    Flow.find({ owner: email, deleted: { $ne: true }, system: { $ne: true } }).select('name description latest_version updated_at last_run').sort({ name: 1 }).lean(),
    Operator.find({ owner: email, deleted: { $ne: true } }).select('name description latest_version official shape updated_at').sort({ name: 1 }).lean(),
    Run.find({ created_by: email, system: { $ne: true } }).select('flow_id flow_name flow_version draft status created_at').sort({ created_at: -1 }).limit(200).lean(),
  ]);
  res.json({ flows, operators, runs });
});

/** Change your own password. */
r.post('/auth/password', async (req, res) => {
  const user = await User.findOne({ email: req.user.email });
  if (!(await user.checkPassword(String(req.body?.current || '')))) throw new HttpError(400, 'the current password is wrong');
  await User.collection.updateOne({ email: user.email }, { $set: { password: await User.hashPassword(checkPassword(req.body?.password, await minPassword())), updated_at: new Date() }, $unset: { must_change_password: '' } });
  await audit(req.user.email, 'user.password', req.user.email);
  res.json({ ok: true });
});

/** Who can be a co-editor: active engineers and admins (name and e-mail only), for the owner's picker. */
r.get('/people', requireRole('engineer'), async (req, res) => {
  res.json(await User.find({ disabled: { $ne: true }, role: { $in: ['engineer', 'admin'] } }, { _id: 0, email: 1, username: 1, name: 1, role: 1 }).sort({ username: 1 }).lean());
});

/** Everyone's User ID by email, so pages show people by their User ID (owners, co-editors, who ran or saved what);
 * `disabled` so pickers offer only active accounts. */
r.get('/users/names', async (req, res) => {
  res.json(await User.find({ pending: { $ne: true } }, { _id: 0, email: 1, username: 1, name: 1, disabled: 1 }).lean());
});

/** Users with how many flows and operators each owns (admins only). */
r.get('/users', requireRole('admin'), async (req, res) => {
  const users = await User.find({}).select('-password').sort({ email: 1 }).lean();
  const count = async (Model, extra = {}) => Object.fromEntries((await Model.aggregate([{ $match: extra }, { $group: { _id: '$owner', n: { $sum: 1 } } }])).map((x) => [x._id, x.n]));
  const flows = await count(Flow, { deleted: { $ne: true } });
  const ops = await count(Operator, { deleted: { $ne: true } });
  res.json(users.map((u) => ({ ...u, flows: flows[u.email] || 0, operators: ops[u.email] || 0 })));
});

r.post('/users', requireRole('admin'), async (req, res) => {
  const { name = '', role = 'engineer', password } = req.body || {};
  const email = String(req.body?.email || '').toLowerCase().trim();
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'enter a valid email address');
  if (!ROLES.includes(role)) throw new HttpError(400, 'role must be viewer, engineer or admin');
  if (await User.exists({ email })) throw new HttpError(409, `a user ${email} already exists`);
  const username = req.body?.username ? checkUsername(req.body.username) : await usernameFrom(email);
  if (await User.exists({ username })) throw new HttpError(409, `the User ID "${username}" is taken`);
  await User.create({ email, username, name: String(name).trim(), role, password: await User.hashPassword(checkPassword(password, await minPassword())) });
  await audit(req.user.email, 'user.create', email, { role });
  res.json({ ok: true });
});

/** Change a user's name, role or password, or disable / enable the account (admins only). */
/**
 * Reset someone's password (admins): a temporary password, shown once to the admin, or the one given. The account
 * is flagged so its owner is asked to choose a new password (cleared when they change it).
 */
/** Approve a pending account and choose its role (admins). */
r.post('/users/:email/approve', requireRole('admin'), async (req, res) => {
  const email = String(req.params.email).toLowerCase();
  const role = ROLES.includes(req.body?.role) ? req.body.role : 'viewer';
  const u = await User.findOneAndUpdate({ email, pending: true }, { $set: { role, disabled: false, approved_by: req.user.email, approved_at: new Date(), updated_at: new Date() }, $unset: { pending: '' } });
  if (!u) throw new HttpError(404, 'no pending request for this email');
  await audit(req.user.email, 'user.approve', email, { role });
  res.json({ ok: true, role });
});

/** Reject a pending request: the request is removed (the person may ask again). */
r.post('/users/:email/reject', requireRole('admin'), async (req, res) => {
  const email = String(req.params.email).toLowerCase();
  const out = await User.deleteOne({ email, pending: true });
  if (!out.deletedCount) throw new HttpError(404, 'no pending request for this email');
  await audit(req.user.email, 'user.reject', email);
  res.json({ ok: true });
});

const RESET_PASSWORD = '12345678';

r.post('/users/:email/reset-password', requireRole('admin'), async (req, res) => {
  const email = String(req.params.email).toLowerCase();
  const user = await User.findOne({ email }).lean();
  if (!user) throw new HttpError(404, 'user not found');
  const temporary = req.body?.password ? null : RESET_PASSWORD; // easy to pass on; the user must change it at the next sign-in
  const password = checkPassword(req.body?.password || temporary);
  await User.collection.updateOne({ email }, { $set: { password: await User.hashPassword(password), must_change_password: true, updated_at: new Date(), updated_by: req.user.email } });
  await audit(req.user.email, 'user.password_reset', email);
  res.json({ ok: true, temporary });
});

r.patch('/users/:email', requireRole('admin'), async (req, res) => {
  const email = String(req.params.email).toLowerCase();
  const user = await User.findOne({ email }).lean();
  if (!user) throw new HttpError(404, 'user not found');
  const b = req.body || {};
  const set = { updated_at: new Date(), updated_by: req.user.email };
  if ('name' in b) set.name = String(b.name || '').trim();
  if ('username' in b) {
    set.username = checkUsername(b.username);
    if (await User.exists({ username: set.username, email: { $ne: email } })) throw new HttpError(409, `the User ID "${set.username}" is taken`);
  }
  if ('role' in b) {
    if (!ROLES.includes(b.role)) throw new HttpError(400, 'role must be viewer, engineer or admin');
    set.role = b.role;
  }
  if ('disabled' in b) set.disabled = !!b.disabled;
  if (b.password) set.password = await User.hashPassword(checkPassword(b.password, await minPassword()));
  const losesAdmin = user.role === 'admin' && !user.disabled && ((set.role && set.role !== 'admin') || set.disabled);
  if (losesAdmin) {
    if (email === req.user.email) throw new HttpError(400, 'you cannot remove your own admin access: ask another admin');
    if ((await User.countDocuments({ role: 'admin', disabled: { $ne: true } })) <= 1) throw new HttpError(400, 'this is the last admin');
  }
  await User.collection.updateOne({ email }, { $set: set });
  const changes = Object.fromEntries(Object.entries(set).filter(([k]) => ['name', 'role', 'disabled'].includes(k)));
  await audit(req.user.email, 'user.update', email, { ...changes, ...(b.password ? { password: 'reset' } : {}) });
  res.json(await User.findOne({ email }).select('-password').lean());
});

export default r;
export { requireUser };

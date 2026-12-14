import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from '../config/env.js';
import { User } from '../models/index.js';
import { HttpError } from '../utils/util.js';

export const ROLES = ['viewer', 'engineer', 'admin'];
const rank = (role) => ROLES.indexOf(role);

const safeEqual = (a = '', b = '') => {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
};

export const signToken = (user) => jwt.sign({ sub: user.email, role: user.role }, config.jwtSecret, { expiresIn: config.jwtExpiresIn });

/** Require a signed-in user (Bearer JWT). Sets req.user. */
export async function requireUser(req, res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) throw new HttpError(401, 'not signed in');
  let payload;
  try {
    payload = jwt.verify(token, config.jwtSecret);
  } catch {
    throw new HttpError(401, 'session expired, sign in again');
  }
  const user = await User.findOne({ email: payload.sub }).select('-password').lean();
  if (!user) throw new HttpError(401, 'unknown user');
  if (user.disabled) throw new HttpError(401, 'this account is disabled');
  req.user = user; // the role is read from the database on every request, so a role change applies at once
  next();
}

/** viewer < engineer < admin. Use after requireUser. */
export const requireRole = (role) => (req, res, next) => {
  if (rank(req.user?.role) < rank(role)) throw new HttpError(403, `requires the ${role} role`);
  next();
};

export const isAdmin = (user) => user?.role === 'admin';

/**
 * Ownership rule: engineers change and run only what they own or co-edit (flows, operators); admins do everything.
 * `who`: the flow or operator document ({owner, editors}): its owner and co-editors may act; or only an owner's email
 * (deleting, handing over, choosing co-editors: the owner or an admin). `verb` completes the message.
 */
export function assertCanEdit(user, who, what, verb = 'change') {
  if (isAdmin(user)) return;
  if (rank(user?.role) < rank('engineer')) throw new HttpError(403, 'requires the engineer role');
  const doc = who && typeof who === 'object' ? who : null;
  const owner = doc ? doc.owner : who;
  if (owner === user.email || (doc && (doc.editors || []).includes(user.email))) return;
  throw new HttpError(403, doc
    ? `${what} belongs to ${owner || 'nobody (only an admin can use it)'}: only its owner, a co-editor or an admin can ${verb} it`
    : `${what} belongs to ${owner || 'nobody (only an admin can use it)'}: only its owner or an admin can ${verb} it`);
}

/** Run drivers and workers authenticate with a shared token. */
export function requireWorker(req, res, next) {
  if (!safeEqual(req.get('x-idfp-token'), config.workerToken)) throw new HttpError(401, 'invalid worker token');
  next();
}

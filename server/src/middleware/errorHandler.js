import mongoose from 'mongoose';
import multer from 'multer';
import { User } from '../models/index.js';
import { langOf, translate } from '../utils/i18n.js';

export function notFoundRoute(req, res) {
  res.status(404).json({ error: translate(`Route not found: ${req.method} ${req.originalUrl}`, langOf(req.get('accept-language'))) });
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  let status = err.status || 500;
  let message = err.message || 'Internal server error';
  let details = err.details;
  if (err instanceof mongoose.Error.ValidationError) {
    status = 400;
    details = Object.fromEntries(Object.entries(err.errors).map(([k, v]) => [k, v.message]));
    message = 'Validation failed';
  } else if (err?.code === 11000) {
    status = 409;
    message = `Duplicate value for ${Object.keys(err.keyValue || {}).join(', ')}`;
  } else if (err instanceof multer.MulterError) {
    status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
  } else if (err?.type === 'entity.parse.failed') {
    status = 400;
  }
  if (status >= 500) console.error(err);
  if (res.headersSent) return res.end();
  const send = (text) => res.status(status).json({ error: translate(text, langOf(req.get('accept-language'))), ...(details && { details }) });
  // in the reader's language (Accept-Language), naming people by User ID; the log above stays English
  withUsernames(message).then(send, () => send(message));
}

/** People are named by User ID, never e-mail: messages are built from the e-mails the data holds (owners, co-editors,
 * "saved by"), so each e-mail of a known account becomes its User ID. Other texts with an @ (name@1.0.0) stay as they are. */
export async function withUsernames(text) {
  const emails = [...new Set(String(text).match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) || [])].map((e) => e.toLowerCase());
  if (!emails.length) return text;
  const users = await User.find({ email: { $in: emails }, username: { $nin: [null, ''] } }).select('email username').lean();
  const byEmail = new Map(users.map((u) => [u.email, u.username]));
  return String(text).replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, (e) => byEmail.get(e.toLowerCase()) ?? e);
}

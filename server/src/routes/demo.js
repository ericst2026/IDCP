/**
 * A small demo API for the examples (example-http-request): what a company service would answer, so that the
 * http_request operator can be tried on a new installation without any outside service. Public: it holds no data.
 *
 *   GET  /api/v1/demo/credit/:customer   a customer's credit check: {customer, rating, credit_limit, checked}
 *   POST /api/v1/demo/text-stats {text}  counts of a text: {chars, words, lines}
 */
import { Router } from 'express';
import crypto from 'node:crypto';
import { HttpError } from '../utils/util.js';

export const publicDemo = Router();

const RATINGS = ['A', 'B', 'C', 'D'];

publicDemo.get('/demo/credit/:customer', (req, res) => {
  const customer = String(req.params.customer || '').trim().slice(0, 100);
  if (!customer) throw new HttpError(400, 'which customer');
  // the same answer for the same customer, every time
  const h = crypto.createHash('sha256').update(customer).digest();
  res.json({ customer, rating: RATINGS[h[0] % RATINGS.length], credit_limit: 1000 * (5 + (h[1] % 96)), checked: true });
});

publicDemo.post('/demo/text-stats', (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text : '';
  res.json({ chars: text.length, words: (text.match(/\S+/g) || []).length, lines: text ? text.split('\n').length : 0 });
});

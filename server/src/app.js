import cors from 'cors';
import express from 'express';
import morgan from 'morgan';
import { config } from './config/env.js';
import { isDbConnected } from './config/db.js';
import { requireUser, requireWorker } from './middleware/auth.js';
import { errorHandler, notFoundRoute } from './middleware/errorHandler.js';
import authRoutes, { publicAuth } from './routes/auth.js';
import flowRoutes from './routes/flows.js';
import internalRoutes from './routes/internal.js';
import operatorRoutes from './routes/operators.js';
import platformRoutes, { publicFiles } from './routes/platform.js';
import runRoutes from './routes/runs.js';
import docRoutes from './routes/docs.js';
import searchRoutes from './routes/search.js';
import transferRoutes from './routes/transfer.js';
import adminRoutes from './routes/admin.js';
import catalogRoutes from './routes/catalog.js';
import checkRuleRoutes from './routes/checkRules.js';
import scanRoutes from './routes/scan.js';
import contentRoutes from './routes/content.js';
import i18nRoutes, { publicI18n } from './routes/i18n.js';
import { publicDemo } from './routes/demo.js';

export function createApp() {
  const app = express();
  app.use(cors({ origin: config.corsOrigins }));
  app.use(express.json({ limit: '50mb' }));
  if (process.env.NODE_ENV !== 'test') {
    // skip the drivers' high-frequency calls in the request log
    app.use(morgan('dev', { skip: (req) => req.originalUrl.startsWith('/internal/') }));
  }

  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', db: isDbConnected() ? 'connected' : 'disconnected', version: '0.2.0', time: new Date().toISOString() });
  });

  // Run drivers and workers (shared-token auth)
  app.use('/internal', requireWorker, internalRoutes);

  // Login is public; everything else requires a user session
  app.use('/api/v1', publicAuth, publicFiles, publicI18n, publicDemo);
  app.use('/api/v1', requireUser, authRoutes, platformRoutes, operatorRoutes, flowRoutes, runRoutes, docRoutes, searchRoutes, transferRoutes, adminRoutes, catalogRoutes, checkRuleRoutes, scanRoutes, contentRoutes, i18nRoutes);

  app.use(notFoundRoute);
  app.use(errorHandler);
  return app;
}

import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import '@xyflow/react/dist/style.css';
import './styles.css';
import App from './App.jsx';
import { AuthProvider } from './auth.jsx';

import { startTranslator } from './i18n.js';
import { applyTheme, storedTheme } from './theme.js';

applyTheme(storedTheme()); // this browser's last theme, before anything is drawn

startTranslator(); // the chosen language, applied to everything shown

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <App />
      </AuthProvider>
    </BrowserRouter>
  </React.StrictMode>,
);

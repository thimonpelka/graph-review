import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { migrateLegacyStorage } from './lib/storage-migration.js';
import './styles/app.css';
import './styles/graph.css';
import './styles/comments.css';

try {
  migrateLegacyStorage(window.localStorage);
} catch {
  // localStorage access itself can throw (blocked site data).
}

const root = document.getElementById('root');
if (!root) throw new Error('missing #root element');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

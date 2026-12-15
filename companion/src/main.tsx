import React from 'react';
import ReactDOM from 'react-dom/client';
import { CompanionApp } from './CompanionApp';
import './index.css';

if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <CompanionApp />
  </React.StrictMode>
);

import React from 'react';
import ReactDOM from 'react-dom/client';
import App, { configureApi } from './App';
import './styles.css';
import './reference-theme.css';

configureApi(import.meta.env.VITE_API_URL || '');

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode><App /></React.StrictMode>
);

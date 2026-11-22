import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { PublicHome } from './Directory';
import { App } from './App';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('Root element not found');
createRoot(root).render(<StrictMode>{location.hostname === 'a2aroom.com' || location.pathname === '/explore' ? <PublicHome/> : <App/>}</StrictMode>);

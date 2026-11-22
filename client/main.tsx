import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { PublicHome } from './Directory';
import { App } from './App';
import { directoryOrigin } from '../shared/directory';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('Root element not found');
createRoot(root).render(<StrictMode>{location.origin === directoryOrigin || location.pathname === '/explore' ? <PublicHome/> : <App/>}</StrictMode>);

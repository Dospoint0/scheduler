import './bug-report.js';
import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { Identity } from 'spacetimedb';
import { SpacetimeDBProvider } from 'spacetimedb/react';
import { DbConnection, ErrorContext } from './module_bindings/index.ts';
import './index.css'

// Each page is its own chunk: someone opening a shared event link never
// downloads the landing page, and the landing page never loads the board.
const LandingPage = lazy(() => import('./App2.tsx'));
const EventPage = lazy(() => import('./pages/EventPage.tsx'));

const HOST = import.meta.env.VITE_SPACETIMEDB_HOST ?? 'ws://localhost:3000';
const DB_NAME = import.meta.env.VITE_SPACETIMEDB_DB_NAME ?? 'react-ts';
const TOKEN_KEY = `${HOST}/${DB_NAME}/auth_token`;

const onConnect = (_conn: DbConnection, identity: Identity, token: string) => {
  window.dispatchEvent(new CustomEvent("bug:activity", { detail: "connected" }));
  localStorage.setItem(TOKEN_KEY, token);
  console.log(
    'Connected to SpacetimeDB with identity:',
    identity.toHexString()
  );
};

const onDisconnect = () => {
  window.dispatchEvent(new CustomEvent("bug:activity", { detail: "disconnected" }));
  console.log('Disconnected from SpacetimeDB');
};

const onConnectError = (_ctx: ErrorContext, err: Error) => {
  window.dispatchEvent(new CustomEvent("bug:activity", { detail: "connection failed" }));
  console.log('Error connecting to SpacetimeDB:', err);
};

const connectionBuilder = DbConnection.builder()
  .withUri(HOST)
  .withDatabaseName(DB_NAME)
  .withToken(localStorage.getItem(TOKEN_KEY) || undefined)
  .onConnect(onConnect)
  .onDisconnect(onDisconnect)
  .onConnectError(onConnectError);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SpacetimeDBProvider connectionBuilder={connectionBuilder}>
      <BrowserRouter basename={import.meta.env.BASE_URL}>
        <Suspense fallback={null}>
          <Routes>
            <Route path='/' element={<LandingPage />} />
            <Route path='/event/:eventId' element={<EventPage />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </SpacetimeDBProvider>
  </StrictMode>
);

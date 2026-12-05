import React from 'react';
import ReactDOM from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { isNativeApp } from './native/platform';
import App from './ui/App';
import { applyLocalWorkflowProfileOnce } from './data/localRoutineProfile';
import { migrateLegacyBrandStorage } from './data/branding';
import './ui/styles.css';

migrateLegacyBrandStorage();

if (!isNativeApp()) registerSW({ immediate: true });

const root = ReactDOM.createRoot(document.getElementById('root')!);

void (async () => {
  let bootstrapError: string | undefined;
  let bootstrapNotice: string | undefined;
  try {
    const profile = await applyLocalWorkflowProfileOnce();
    if (profile.status === 'applied') {
      bootstrapNotice = `Your local routine setup is ready: ${profile.routinesUpdated} routines across ${profile.blocksCreated} blocks.`;
    }
  } catch (cause) {
    bootstrapError = cause instanceof Error ? cause.message : 'Softly Forward could not apply the local routine setup.';
  }

  root.render(
    <React.StrictMode>
      <App bootstrapError={bootstrapError} bootstrapNotice={bootstrapNotice} />
    </React.StrictMode>,
  );
})();

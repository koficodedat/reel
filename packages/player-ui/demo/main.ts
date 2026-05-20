import { createPlayerUI } from '../src/index.js';
import type { SessionRef } from '../src/index.js';

const container = document.getElementById('app') as HTMLElement;

const session: SessionRef = {
  sessionId: 'demo-session-001',
};

createPlayerUI(container, {
  session,
  defaultDock: 'right',
});

console.log('[reel-demo] Player UI mounted');

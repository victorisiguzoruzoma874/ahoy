// AHOY client entry. Owner: lead. Wires the network, the store, the 3D world, the UI, audio and the tutorial together.
import { Connection } from './net/connection';
import { Store } from './state/store';
import { createWorld } from './world/index';
import { createUI } from './ui/index';
import { createAudio } from './audio/index';
import { createTutorial } from './tutorial/index';
import { startPlatform } from './platform/viewport';
import './ui/styles.css';
import './ui/theme.css';
import './ui/responsive-lobby.css';
import './ui/responsive-hud.css';
import './ui/campaign.css';
import './ui/clock.css';
import './ui/dive.css';

if (new URLSearchParams(location.search).get('cast') === '1') {
  import('./world/characters/viewer').then(m => m.createCastViewer());
} else if (new URLSearchParams(location.search).get('ships') === '1') {
  import('./world/ship-viewer').then(m => m.createShipViewer());
} else if (new URLSearchParams(location.search).get('models') === '1') {
  import('./world/model-viewer').then(m => m.createModelViewer());
} else if (new URLSearchParams(location.search).get('tigers') === '1') {
  import('./world/tiger-preview').then(m => m.createTigerPreview());
} else if (new URLSearchParams(location.search).get('primates') === '1') {
  import('./world/primate-preview').then(m => m.createPrimatePreview());
} else if (new URLSearchParams(location.search).get('domestic') === '1') {
  import('./world/domestic-preview').then(m => m.createDomesticPreview());
} else if (new URLSearchParams(location.search).get('treelab') === '1') {
  import('./world/tree-lab').then(m => m.createTreeLab());
} else if (new URLSearchParams(location.search).get('island')) {
  import('./world/island-viewer').then(m => m.createIslandViewer());
} else {
const store = new Store();
const net = new Connection(store);
startPlatform(store); // <html> --vvh / --kb-inset / data-orient / data-device / data-mode, zoom guards, rotate hint

createWorld(document.getElementById('world')!, store, net);
createUI(document.getElementById('ui')!, store, net);
createAudio(store);
createTutorial(document.getElementById('tutorial')!, store, net);

net.connect();
const castLink = document.createElement('a');
castLink.href = '/?cast=1';
castLink.textContent = 'Meet the 10 characters';
castLink.style.cssText = 'position:fixed;bottom:12px;left:12px;z-index:30;padding:8px 12px;background:#102630e8;color:#e4c680;border:1px solid #a78b55;border-radius:5px;font:12px system-ui;text-decoration:none';
document.body.append(castLink);
// Lobby only: at sea the bottom-left corner belongs to the chat input.
const syncCastLink = () => { castLink.style.display = store.mode === 'lobby' ? '' : 'none'; };
store.subscribe(syncCastLink);
syncCastLink();
}

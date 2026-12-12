import { mergeAcceptance, routingAcceptance } from './trusted-delivery.js';

mergeAcceptance();
routingAcceptance();
await import('./slow-check.test.js');
await import('./operation-recovery.test.js');

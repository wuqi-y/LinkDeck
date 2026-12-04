// Electron's native ESM entry awaits registration before importing TypeScript.
import { register } from 'tsx/esm/api';
register();
await import('./main.ts');

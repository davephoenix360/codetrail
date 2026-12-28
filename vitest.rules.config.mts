import { mergeConfig } from 'vitest/config';

import base from './vitest.config.mts';

/** Security-rules tests. They need the Firestore emulator: `npm run test:rules`. */
const config = mergeConfig(base, {});
config.test.include = ['src/**/*.rules-test.ts'];
export default config;

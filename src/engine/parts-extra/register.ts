import { BUILTIN_DEVICE_DEFS } from '../builtinDevices.ts';
import { EXTRA_PARTS } from './defs.ts';

/** Side-effect import (from `catalog.ts`): makes the extra parts resolvable like any builtin device */
for (const p of EXTRA_PARTS) BUILTIN_DEVICE_DEFS[p.def.deviceId] = p.def;

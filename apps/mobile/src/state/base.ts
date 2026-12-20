import { createApertureEnvironmentAtoms } from "@t3tools/client-runtime/state/aperture";
import { createBaseEnvironmentAtoms } from "@t3tools/client-runtime/state/base";

import { connectionAtomRuntime } from "../connection/runtime";

/** Notes, vault and GPU status of each connected environment. */
export const baseEnvironment = createBaseEnvironmentAtoms(connectionAtomRuntime);

export const apertureLabRuns = createApertureEnvironmentAtoms(connectionAtomRuntime).labRuns;

import { parseProductProfile, productHasBaseSurfaces } from "@t3tools/contracts";

/**
 * Whether this build is Base: it shows Notes, the vault and GPU status beside
 * agent threads. Decided when the bundle is built, so every other profile
 * ships without the surfaces. A surface still needs the environment to
 * advertise its capability before it calls the environment for it.
 */
export const IS_BASE_PRODUCT = productHasBaseSurfaces(
  parseProductProfile(import.meta.env.VITE_PRODUCT_PROFILE),
);

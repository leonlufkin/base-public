import { parseProductProfile, productHasBaseSurfaces } from "@t3tools/contracts";
import Constants from "expo-constants";

/**
 * Whether this build is Base: it shows Notes, the vault and GPU status beside
 * agent threads. Decided when the app is built (`T3_PRODUCT_PROFILE`), so
 * every other profile ships without the surfaces.
 */
export const IS_BASE_PRODUCT = productHasBaseSurfaces(
  parseProductProfile(
    typeof Constants.expoConfig?.extra?.productProfile === "string"
      ? Constants.expoConfig.extra.productProfile
      : undefined,
  ),
);

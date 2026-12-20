import { parseProductProfile } from "@t3tools/contracts";
import { keybindingDefaultsForProfile } from "@t3tools/shared/keybindings";

export const { rules: DEFAULT_KEYBINDINGS, resolved: DEFAULT_RESOLVED_KEYBINDINGS } =
  keybindingDefaultsForProfile(parseProductProfile(import.meta.env.VITE_PRODUCT_PROFILE));

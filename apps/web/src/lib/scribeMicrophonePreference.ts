import * as Schema from "effect/Schema";
import { getLocalStorageItem, useLocalStorage } from "../hooks/useLocalStorage";

// Media device IDs belong to this renderer origin, not to a T3 environment or project.
const key = "t3code:scribe-microphone";
const preference = Schema.NullOr(Schema.Struct({ deviceId: Schema.String, label: Schema.String }));

export function useScribeMicrophone() {
  return useLocalStorage(key, null, preference);
}

export function getScribeMicrophone() {
  return getLocalStorageItem(key, preference);
}

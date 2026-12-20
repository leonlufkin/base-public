import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, NotesAccess } from "@t3tools/contracts";
import { useEffect, useMemo, useRef } from "react";

import { isElectron } from "~/env";
import { baseEnvironment } from "~/state/base";
import { useEnvironmentHttpBaseUrl, usePrimaryEnvironment } from "~/state/environments";
import { useNotesHttpAccess } from "~/state/notesAccess";
import { useAtomCommand } from "~/state/use-atom-command";

import type { NoteBlobGrant } from "./noteBlobs";
import { NoteRequestError, type NoteEnvironmentIo } from "./noteSync";

const DEVICE_NAME_CHARACTERS = 64;

/**
 * The name this client signs a note revision with. The desktop app runs its
 * own environment, whose label is the computer's name; a browser has no
 * machine name to offer and signs as "Web".
 */
export function useNoteDeviceName(): string {
  const primaryEnvironment = usePrimaryEnvironment();
  const hostName = isElectron ? primaryEnvironment?.serverConfig?.environment.label.trim() : "";
  return hostName ? Array.from(hostName).slice(0, DEVICE_NAME_CHARACTERS).join("") : "Web";
}

/** A command's value, or a `NoteRequestError` that says whether the environment was out of reach. */
export function noteRequestValue<A>(result: AtomCommandResult<A, unknown>): A {
  if (result._tag === "Success") return result.value;
  if (isAtomCommandInterrupted(result)) {
    throw new NoteRequestError("The request was interrupted.", false);
  }
  const error = squashAtomCommandFailure(result);
  const tag =
    typeof error === "object" && error !== null && "_tag" in error ? String(error._tag) : "";
  throw new NoteRequestError(
    error instanceof Error && error.message.trim().length > 0
      ? error.message
      : "The environment request failed.",
    tag === "EnvironmentRpcUnavailableError" || tag === "EnvironmentNotRegisteredError",
  );
}

/**
 * One kind of notes access grant as the editor's requests use it. The hook's
 * grant is replaced on a schedule; `renew` asks for one now, for a request
 * the environment refused, and its answer is used until the hook has a newer.
 */
function useNoteBlobGrant(environmentId: EnvironmentId | null, access: NotesAccess): NoteBlobGrant {
  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const granted = useNotesHttpAccess(environmentId, access);
  const createGrant = useAtomCommand(baseEnvironment.notes.createAccessGrant, {
    reportFailure: false,
  });
  const current = useRef({ environmentId, httpBaseUrl, granted, createGrant });
  const renewed = useRef<{ readonly url: string; readonly over: string | null } | null>(null);
  useEffect(() => {
    current.current = { environmentId, httpBaseUrl, granted, createGrant };
  });
  return useMemo(
    () => ({
      baseUrl: () => {
        const scheduled = current.current.granted.baseUrl;
        return renewed.current !== null && renewed.current.over === scheduled
          ? renewed.current.url
          : scheduled;
      },
      renew: async () => {
        const { environmentId: target, httpBaseUrl: origin, granted: hook } = current.current;
        if (target === null || origin === null) return null;
        const result = await current.current.createGrant({
          environmentId: target,
          input: { access },
        });
        if (result._tag !== "Success") return null;
        const url = resolveAssetUrl(origin, result.value.basePath);
        if (url === null) return null;
        renewed.current = { url, over: hook.baseUrl };
        // Covers and pictures shown through the hook's grant need a new one as well.
        hook.refresh();
        return url;
      },
    }),
    [access],
  );
}

/**
 * How the note editor reaches an environment. The object is stable for the
 * component's life and always uses the latest grants and connection.
 * `canWrite` false asks for no write grant, which the environment would refuse.
 */
export function useNoteEnvironmentIo(
  environmentId: EnvironmentId,
  canWrite: boolean,
): NoteEnvironmentIo {
  const getNote = useAtomCommand(baseEnvironment.notes.get, { reportFailure: false });
  const putNote = useAtomCommand(baseEnvironment.notes.put, { reportFailure: false });
  const readGrant = useNoteBlobGrant(environmentId, "read");
  const writeGrant = useNoteBlobGrant(canWrite ? environmentId : null, "write");
  const deviceName = useNoteDeviceName();
  const current = useRef({ environmentId, getNote, putNote, deviceName });
  useEffect(() => {
    current.current = { environmentId, getNote, putNote, deviceName };
  });
  return useMemo(
    () => ({
      getNote: async (noteId) =>
        noteRequestValue(
          await current.current.getNote({
            environmentId: current.current.environmentId,
            input: { noteId },
          }),
        ).note,
      putNote: async (note, baseRevision) =>
        noteRequestValue(
          await current.current.putNote({
            environmentId: current.current.environmentId,
            input: { note, baseRevision },
          }),
        ),
      readGrant,
      writeGrant,
      deviceName: () => current.current.deviceName,
    }),
    [readGrant, writeGrant],
  );
}

import type { EnvironmentId } from "@t3tools/contracts";

type LabAvailability = "restricted" | "disabled" | "setup" | "ready";

interface LabCandidate {
  readonly environmentId: EnvironmentId;
  readonly permitted: boolean;
  readonly labEnabled: boolean;
  readonly configured: boolean;
}

function availability(candidate: LabCandidate): LabAvailability {
  if (!candidate.permitted) return "restricted";
  if (!candidate.labEnabled) return "disabled";
  return candidate.configured ? "ready" : "setup";
}

const priority: Record<LabAvailability, number> = {
  ready: 5,
  setup: 4,
  disabled: 3,
  restricted: 2,
};

/** Prefer a usable paired environment, breaking ties with Home's environment filter. */
export function chooseApertureTarget<T extends LabCandidate>(
  candidates: readonly T[],
  preferredId: EnvironmentId | null,
): { candidate: T; status: LabAvailability } | null {
  let best: { candidate: T; status: LabAvailability } | null = null;
  for (const candidate of candidates) {
    const status = availability(candidate);
    if (
      best === null ||
      priority[status] > priority[best.status] ||
      (status === best.status && candidate.environmentId === preferredId)
    ) {
      best = { candidate, status };
    }
  }
  return best;
}

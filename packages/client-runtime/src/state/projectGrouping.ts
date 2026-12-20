import { scopedProjectKey, scopeProjectRef } from "../environment/scoped.ts";
import {
  repositoryGroupingDisplayNameOf,
  repositoryGroupingKeyOf,
  type EnvironmentId,
  type RepositoryIdentity,
  type ScopedProjectRef,
  type SidebarProjectGroupingMode,
} from "@t3tools/contracts";
import type { ClientSettings } from "@t3tools/contracts/settings";

import type { EnvironmentProject } from "./models.ts";
import { normalizeProjectPathForComparison } from "./projects.ts";

export interface ProjectGroupingSettings {
  readonly sidebarProjectGroupingMode: SidebarProjectGroupingMode;
  readonly sidebarProjectGroupingOverrides: Record<string, SidebarProjectGroupingMode>;
}

export type ProjectGroupingMode = SidebarProjectGroupingMode;

export function selectProjectGroupingSettings(settings: ClientSettings): ProjectGroupingSettings {
  return {
    sidebarProjectGroupingMode: settings.sidebarProjectGroupingMode,
    sidebarProjectGroupingOverrides: settings.sidebarProjectGroupingOverrides,
  };
}

function uniqueNonEmptyValues(values: ReadonlyArray<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const value of values) {
    const trimmed = value?.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    unique.push(trimmed);
  }
  return unique;
}

function normalizeLabelForCollision(label: string): string {
  return label.trim().toLocaleLowerCase("en-US");
}

function lastPathSegment(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) {
    return undefined;
  }
  const segments = trimmed.split("/").filter((segment) => segment.length > 0);
  return segments.at(-1);
}

function repositoryPathFromCanonicalKey(canonicalKey: string): string | undefined {
  const segments = canonicalKey.split("/").filter((segment) => segment.length > 0);
  if (segments.length <= 1) {
    return segments[0];
  }
  return segments.slice(1).join("/");
}

function repositoryGroupingShortNameOf(identity: RepositoryIdentity): string | undefined {
  if (identity.origin) {
    return lastPathSegment(identity.origin.displayName ?? identity.origin.canonicalKey);
  }
  return identity.name?.trim() || lastPathSegment(identity.displayName ?? identity.canonicalKey);
}

function repositoryDisambiguatorOf(identity: RepositoryIdentity): string | undefined {
  return (
    repositoryGroupingDisplayNameOf(identity) ??
    repositoryPathFromCanonicalKey(repositoryGroupingKeyOf(identity))
  );
}

function deriveRepositoryRelativeProjectPath(
  project: Pick<EnvironmentProject, "workspaceRoot" | "repositoryIdentity">,
): string | null {
  const rootPath = project.repositoryIdentity?.rootPath?.trim();
  if (!rootPath) {
    return null;
  }

  const normalizedProjectPath = normalizeProjectPathForComparison(project.workspaceRoot);
  const normalizedRootPath = normalizeProjectPathForComparison(rootPath);
  if (normalizedProjectPath.length === 0 || normalizedRootPath.length === 0) {
    return null;
  }

  if (normalizedProjectPath === normalizedRootPath) {
    return "";
  }

  const separator = normalizedRootPath.includes("\\") ? "\\" : "/";
  const rootPrefix = `${normalizedRootPath}${separator}`;
  if (!normalizedProjectPath.startsWith(rootPrefix)) {
    return null;
  }

  return normalizedProjectPath.slice(rootPrefix.length).replaceAll("\\", "/");
}

export function derivePhysicalProjectKeyFromPath(environmentId: string, cwd: string): string {
  return `${environmentId}:${normalizeProjectPathForComparison(cwd)}`;
}

export function derivePhysicalProjectKey(
  project: Pick<EnvironmentProject, "environmentId" | "workspaceRoot">,
): string {
  return derivePhysicalProjectKeyFromPath(project.environmentId, project.workspaceRoot);
}

export function deriveProjectGroupingOverrideKey(
  project: Pick<EnvironmentProject, "environmentId" | "workspaceRoot">,
): string {
  return derivePhysicalProjectKey(project);
}

export function getProjectOrderKey(
  project: Pick<EnvironmentProject, "environmentId" | "workspaceRoot">,
): string {
  return derivePhysicalProjectKey(project);
}

export function resolveProjectGroupingMode(
  project: Pick<EnvironmentProject, "environmentId" | "workspaceRoot">,
  settings: ProjectGroupingSettings,
): SidebarProjectGroupingMode {
  return (
    settings.sidebarProjectGroupingOverrides?.[deriveProjectGroupingOverrideKey(project)] ??
    settings.sidebarProjectGroupingMode
  );
}

function deriveRepositoryScopedKey(
  project: Pick<EnvironmentProject, "workspaceRoot" | "repositoryIdentity">,
  groupingMode: SidebarProjectGroupingMode,
): string | null {
  const canonicalKey = project.repositoryIdentity
    ? repositoryGroupingKeyOf(project.repositoryIdentity)
    : null;
  if (!canonicalKey) {
    return null;
  }

  if (groupingMode === "repository") {
    return canonicalKey;
  }

  const relativeProjectPath = deriveRepositoryRelativeProjectPath(project);
  if (relativeProjectPath === null) {
    return canonicalKey;
  }

  return relativeProjectPath.length === 0
    ? canonicalKey
    : `${canonicalKey}::${relativeProjectPath}`;
}

export function deriveLogicalProjectKey(
  project: Pick<
    EnvironmentProject,
    "environmentId" | "id" | "workspaceRoot" | "repositoryIdentity"
  >,
  options?: {
    readonly groupingMode?: SidebarProjectGroupingMode;
  },
): string {
  const groupingMode = options?.groupingMode ?? "repository";
  if (groupingMode === "separate") {
    return derivePhysicalProjectKey(project);
  }

  return (
    deriveRepositoryScopedKey(project, groupingMode) ??
    derivePhysicalProjectKey(project) ??
    scopedProjectKey(scopeProjectRef(project.environmentId, project.id))
  );
}

export function deriveLogicalProjectKeyFromSettings(
  project: Pick<
    EnvironmentProject,
    "environmentId" | "id" | "workspaceRoot" | "repositoryIdentity"
  >,
  settings: ProjectGroupingSettings,
): string {
  return deriveLogicalProjectKey(project, {
    groupingMode: resolveProjectGroupingMode(project, settings),
  });
}

export function deriveProjectGroupLabel(input: {
  readonly representative: Pick<EnvironmentProject, "title" | "repositoryIdentity">;
  readonly members: ReadonlyArray<Pick<EnvironmentProject, "title" | "repositoryIdentity">>;
}): string {
  const sharedTitles = uniqueNonEmptyValues(input.members.map((member) => member.title));
  if (sharedTitles.length === 1) {
    return sharedTitles[0]!;
  }

  const sharedRepositoryNames = uniqueNonEmptyValues(
    input.members.map((member) =>
      member.repositoryIdentity ? repositoryGroupingShortNameOf(member.repositoryIdentity) : null,
    ),
  );
  if (sharedRepositoryNames.length === 1) {
    return sharedRepositoryNames[0]!;
  }

  const sharedDisplayNames = uniqueNonEmptyValues(
    input.members.map((member) =>
      member.repositoryIdentity ? repositoryGroupingDisplayNameOf(member.repositoryIdentity) : null,
    ),
  );
  if (sharedDisplayNames.length === 1) {
    return sharedDisplayNames[0]!;
  }

  return input.representative.title;
}

export interface ProjectGroupMember<TProject extends EnvironmentProject = EnvironmentProject> {
  readonly physicalProjectKey: string;
  readonly project: TProject;
}

export interface ProjectGroup<TProject extends EnvironmentProject = EnvironmentProject> {
  readonly key: string;
  readonly label: string;
  readonly representative: TProject;
  readonly members: ReadonlyArray<ProjectGroupMember<TProject>>;
  readonly memberProjectRefs: ReadonlyArray<ScopedProjectRef>;
}

function splitWorkspacePathSegments(workspaceRoot: string): string[] {
  return normalizeProjectPathForComparison(workspaceRoot)
    .split(/[\\/]+/)
    .filter((segment) => segment.length > 0);
}

function groupCollisionBuckets(labels: ReadonlyArray<string>): Map<string, number[]> {
  const buckets = new Map<string, number[]>();
  labels.forEach((label, index) => {
    const key = normalizeLabelForCollision(label);
    if (key.length === 0) {
      return;
    }
    const existing = buckets.get(key);
    if (existing) {
      existing.push(index);
    } else {
      buckets.set(key, [index]);
    }
  });
  return buckets;
}

function deriveGroupRepositoryDisambiguator(
  members: ReadonlyArray<Pick<EnvironmentProject, "repositoryIdentity">>,
): string | null {
  const sharedDisplayNames = uniqueNonEmptyValues(
    members.map((member) =>
      member.repositoryIdentity ? repositoryDisambiguatorOf(member.repositoryIdentity) : null,
    ),
  );
  return sharedDisplayNames.length === 1 ? sharedDisplayNames[0]! : null;
}

function deriveShortestDistinguishingPathSuffixes(
  segmentLists: ReadonlyArray<ReadonlyArray<string>>,
): string[] | null {
  const maxDepth = Math.max(0, ...segmentLists.map((segments) => segments.length));
  if (maxDepth === 0) {
    return null;
  }

  const fullNormalized = new Set(
    segmentLists.map((segments) => segments.join("/").toLocaleLowerCase("en-US")),
  );
  if (fullNormalized.size <= 1) {
    return null;
  }

  let bestSuffixes: string[] | null = null;
  let bestUniqueCount = 1;
  for (let depth = 1; depth <= maxDepth; depth++) {
    const suffixes = segmentLists.map((segments) => segments.slice(-depth).join("/"));
    const uniqueCount = new Set(suffixes.map((suffix) => suffix.toLocaleLowerCase("en-US"))).size;
    if (uniqueCount > bestUniqueCount) {
      bestSuffixes = suffixes;
      bestUniqueCount = uniqueCount;
    }
    if (uniqueCount === segmentLists.length) {
      return suffixes;
    }
  }
  return bestSuffixes;
}

function disambiguateProjectGroupLabels<TProject extends EnvironmentProject>(
  groups: ReadonlyArray<ProjectGroup<TProject>>,
): ReadonlyArray<ProjectGroup<TProject>> {
  if (groups.length <= 1) {
    return groups;
  }

  const labels = groups.map((group) => group.label);

  // Stage 1: disambiguate duplicate labels across distinct repositories with `owner/repo`.
  for (const indices of groupCollisionBuckets(labels).values()) {
    if (indices.length <= 1) {
      continue;
    }
    const proposed = indices.map((index) => {
      const group = groups[index]!;
      return (
        deriveGroupRepositoryDisambiguator(group.members.map((member) => member.project)) ??
        labels[index]!
      );
    });
    const distinctProposed = new Set(proposed.map(normalizeLabelForCollision));
    if (distinctProposed.size > 1) {
      indices.forEach((groupIndex, position) => {
        labels[groupIndex] = proposed[position]!;
      });
    }
  }

  // Stage 2: disambiguate any remaining duplicates (e.g. local folders, monorepo
  // subprojects, or separate clones of the same repo) with their shortest
  // distinguishing workspace path suffix.
  for (const indices of groupCollisionBuckets(labels).values()) {
    if (indices.length <= 1) {
      continue;
    }
    const segmentLists = indices.map((index) =>
      splitWorkspacePathSegments(groups[index]!.representative.workspaceRoot),
    );
    const allMatchBasename = indices.every((index, position) => {
      const basename = segmentLists[position]?.at(-1);
      return (
        basename !== undefined &&
        normalizeLabelForCollision(basename) === normalizeLabelForCollision(labels[index]!)
      );
    });

    if (allMatchBasename) {
      const parentLists = segmentLists.map((segments) => segments.slice(0, -1));
      const parentSuffixes = deriveShortestDistinguishingPathSuffixes(parentLists);
      if (!parentSuffixes) {
        continue;
      }
      indices.forEach((groupIndex, position) => {
        const parentSuffix = parentSuffixes[position];
        if (parentSuffix) {
          labels[groupIndex] = `${parentSuffix}/${labels[groupIndex]!}`;
        }
      });
      continue;
    }

    const basenames = segmentLists.map((segments) => segments.at(-1) ?? "");
    const allShareSameBasename =
      basenames.every((basename) => basename.length > 0) &&
      new Set(basenames.map((basename) => basename.toLocaleLowerCase("en-US"))).size === 1;
    const candidateSegments = allShareSameBasename
      ? segmentLists.map((segments) => segments.slice(0, -1))
      : segmentLists;
    const pathSuffixes = deriveShortestDistinguishingPathSuffixes(candidateSegments);
    if (!pathSuffixes) {
      continue;
    }
    indices.forEach((groupIndex, position) => {
      const suffix = pathSuffixes[position];
      if (suffix) {
        labels[groupIndex] = `${labels[groupIndex]!} (${suffix})`;
      }
    });
  }

  return groups.map((group, index) =>
    labels[index] === group.label ? group : { ...group, label: labels[index]! },
  );
}

function projectFreshnessTime(project: EnvironmentProject): number {
  const updatedAtTime = Date.parse(project.updatedAt);
  if (Number.isFinite(updatedAtTime)) {
    return updatedAtTime;
  }
  const createdAtTime = Date.parse(project.createdAt);
  return Number.isFinite(createdAtTime) ? createdAtTime : 0;
}

function shouldReplacePhysicalProjectWinner<TProject extends EnvironmentProject>(
  existing: TProject,
  candidate: TProject,
): boolean {
  const freshnessDelta = projectFreshnessTime(candidate) - projectFreshnessTime(existing);
  return freshnessDelta > 0 || (freshnessDelta === 0 && candidate.id > existing.id);
}

function selectProjectIdentitySource<TProject extends EnvironmentProject>(
  projects: ReadonlyArray<TProject>,
  winner: TProject,
): TProject {
  if (winner.repositoryIdentity !== null) {
    return winner;
  }

  let freshestIdentifiedProject: TProject | null = null;
  for (const project of projects) {
    if (project.repositoryIdentity === null) {
      continue;
    }
    if (
      freshestIdentifiedProject === null ||
      shouldReplacePhysicalProjectWinner(freshestIdentifiedProject, project)
    ) {
      freshestIdentifiedProject = project;
    }
  }
  return freshestIdentifiedProject ?? winner;
}

/**
 * Builds logical project groups without losing the physical projects that
 * remain the actual navigation and task-creation targets.
 *
 * Presentation-specific metadata, filtering, and activity sorting stay in
 * each client. Grouping modes, overrides, physical deduplication, labels, and
 * member preservation live here so web and mobile cannot drift.
 */
export function buildProjectGroups<TProject extends EnvironmentProject>(input: {
  readonly projects: ReadonlyArray<TProject>;
  readonly settings: ProjectGroupingSettings;
  readonly preferredEnvironmentId?: EnvironmentId | null;
}): ReadonlyArray<ProjectGroup<TProject>> {
  const projectsByPhysicalKey = new Map<string, TProject[]>();
  for (const project of input.projects) {
    const physicalProjectKey = derivePhysicalProjectKey(project);
    const existing = projectsByPhysicalKey.get(physicalProjectKey);
    if (existing) {
      existing.push(project);
    } else {
      projectsByPhysicalKey.set(physicalProjectKey, [project]);
    }
  }

  const logicalKeyByPhysicalKey = new Map<string, string>();
  const groupedMembers = new Map<string, ProjectGroupMember<TProject>[]>();
  for (const [physicalProjectKey, physicalProjects] of projectsByPhysicalKey) {
    const winner = physicalProjects.reduce((current, candidate) =>
      shouldReplacePhysicalProjectWinner(current, candidate) ? candidate : current,
    );
    const identitySource = selectProjectIdentitySource(physicalProjects, winner);
    const logicalKey = deriveLogicalProjectKey(identitySource, {
      groupingMode: resolveProjectGroupingMode(winner, input.settings),
    });
    logicalKeyByPhysicalKey.set(physicalProjectKey, logicalKey);
    const member = { physicalProjectKey, project: winner };
    const existing = groupedMembers.get(logicalKey);
    if (existing) {
      existing.push(member);
    } else {
      groupedMembers.set(logicalKey, [member]);
    }
  }

  const projectRefsByLogicalKey = new Map<string, ScopedProjectRef[]>();
  const seenProjectRefs = new Set<string>();
  for (const project of input.projects) {
    const physicalProjectKey = derivePhysicalProjectKey(project);
    const logicalKey =
      logicalKeyByPhysicalKey.get(physicalProjectKey) ??
      deriveLogicalProjectKeyFromSettings(project, input.settings);
    const projectRefKey = scopedProjectKey(scopeProjectRef(project.environmentId, project.id));
    if (seenProjectRefs.has(projectRefKey)) continue;
    seenProjectRefs.add(projectRefKey);
    const projectRef = scopeProjectRef(project.environmentId, project.id);
    const existing = projectRefsByLogicalKey.get(logicalKey);
    if (existing) {
      existing.push(projectRef);
    } else {
      projectRefsByLogicalKey.set(logicalKey, [projectRef]);
    }
  }

  const preferredEnvironmentId = input.preferredEnvironmentId ?? null;
  const groups = Array.from(groupedMembers, ([key, members]) => {
    const representative =
      (preferredEnvironmentId
        ? members.find((member) => member.project.environmentId === preferredEnvironmentId)?.project
        : null) ?? members[0]!.project;
    return {
      key,
      label:
        members.length > 1
          ? deriveProjectGroupLabel({
              representative,
              members: members.map((member) => member.project),
            })
          : representative.title,
      representative,
      members,
      memberProjectRefs: projectRefsByLogicalKey.get(key) ?? [],
    };
  });

  return disambiguateProjectGroupLabels(groups);
}

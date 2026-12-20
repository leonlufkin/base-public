// @effect-diagnostics nodeBuiltinImport:off - the expected revision is hashed
// independently of the service, and the hooks the service awaits between its
// steps change the disk from plain promises.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId, VAULT_LIMITS, type Project } from "@t3tools/contracts";
import { HostProcessPlatform } from "@t3tools/shared/hostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VaultService from "./VaultService.ts";
import type { BeforeUse } from "./vaultFiles.ts";
import { MAXIMUM_SCAN_LINKS, makeVaultScanCache, scanVault } from "./vaultScan.ts";
import { makeChangeSignal, type WatchFolder } from "./vaultWatcher.ts";

/** The projects the stubbed project service knows, by id. */
const projectRoots = new Map<ProjectId, string>();

const layerProjects = Layer.mock(ProjectService.ProjectService)({
  getById: (projectId) => {
    const workspaceRoot = projectRoots.get(projectId);
    if (workspaceRoot === undefined) return Effect.succeedNone;
    const project: Project = {
      id: projectId,
      title: "Vault",
      workspaceRoot,
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      deletedAt: null,
    };
    return Effect.succeedSome(project);
  },
});

const layerTest = VaultService.layer.pipe(
  Layer.provideMerge(layerProjects),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(NodeServices.layer),
);

let projectCount = 0;

/** A project rooted at a fresh temp directory holding `files`; a vault unless `vault` is false. */
const makeProject = Effect.fn("makeProject")(function* (
  files: Readonly<Record<string, string | Uint8Array>> = {},
  options: { readonly vault?: boolean } = {},
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-vault-test-" });
  for (const [relativePath, contents] of Object.entries(files)) {
    const absolutePath = path.join(root, relativePath);
    yield* fileSystem.makeDirectory(path.dirname(absolutePath), { recursive: true });
    yield* typeof contents === "string"
      ? fileSystem.writeFileString(absolutePath, contents)
      : fileSystem.writeFile(absolutePath, contents);
  }
  projectCount += 1;
  const projectId = ProjectId.make(`vault-test-${projectCount}`);
  projectRoots.set(projectId, root);
  if (options.vault !== false) {
    const settings = yield* ServerSettings.ServerSettingsService;
    const current = yield* settings.getSettings;
    yield* settings.updateSettings({ vaultProjectIds: [...current.vaultProjectIds, projectId] });
  }
  return { projectId, root, at: (relativePath: string) => path.join(root, relativePath) };
});

const sha256 = (bytes: Uint8Array | string) =>
  NodeCrypto.createHash("sha256").update(bytes).digest("hex");

/**
 * Runs `run` against a vault whose folder `a` is swapped for a symbolic link
 * to a folder outside the vault at one exact moment: the first time (or the
 * `nth`) the service is about to make `before` use of a path, of one named
 * `named` when given. The check of `a` came earlier, so this is the swap a
 * racing writer would time. Fails unless the swap happened and the outside
 * folder still holds exactly `outside` afterwards. `parked` is where the
 * vault's real `a` was moved to.
 */
const withFolderSwapped = Effect.fn("withFolderSwapped")(function* <A, E, R>(
  setup: {
    readonly vault: Readonly<Record<string, string>>;
    readonly outside: Readonly<Record<string, string>>;
    readonly before: Parameters<BeforeUse>[0];
    readonly named?: string;
    readonly nth?: number;
  },
  run: (
    vault: VaultService.VaultService["Service"],
    projectId: ProjectId,
  ) => Effect.Effect<A, E, R>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const outside = yield* makeProject(setup.outside, { vault: false });
  const parking = yield* makeProject({}, { vault: false });
  const project = yield* makeProject(setup.vault);
  const parked = path.join(parking.root, "a");
  let remaining = setup.nth ?? 1;
  const beforeUse: BeforeUse = async (use, absolutePath) => {
    if (remaining === 0 || use !== setup.before) return;
    if (setup.named !== undefined && NodePath.basename(absolutePath) !== setup.named) return;
    remaining -= 1;
    if (remaining > 0) return;
    await NodeFSP.rename(project.at("a"), parked);
    await NodeFSP.symlink(outside.root, project.at("a"));
  };
  const result = yield* VaultService.VaultService.pipe(
    Effect.flatMap((vault) => run(vault, project.projectId)),
    Effect.provide(VaultService.layerTest({ beforeUse })),
  );
  expect(remaining).toBe(0);
  expect((yield* fileSystem.readDirectory(outside.root)).toSorted()).toEqual(
    Object.keys(setup.outside).toSorted(),
  );
  for (const [name, contents] of Object.entries(setup.outside)) {
    expect(yield* fileSystem.readFileString(outside.at(name))).toBe(contents);
  }
  return { result, project, parked: (name: string) => path.join(parked, name) };
});

/** A stand-in for `fs.watch` that records the folders watched and lets a test report changes. */
const makeFakeWatch = () => {
  const open = new Map<string, (filename: string | null) => void>();
  const attached: Array<{ readonly folder: string; readonly recursive: boolean }> = [];
  const watch: WatchFolder = (folder, recursive, onChange) => {
    attached.push({ folder, recursive });
    open.set(folder, onChange);
    return { close: () => open.delete(folder), on: () => undefined };
  };
  return {
    watch,
    /** Every watch ever placed, in order. */
    attached,
    /** The folders watched now. */
    watched: () => [...open.keys()],
    report: (folder: string, filename: string) => open.get(folder)?.(filename),
  };
};

it.layer(layerTest, { excludeTestServices: true })("VaultService", (it) => {
  it.effect("indexes Markdown notes and folders, leaving hidden entries out", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const vault = yield* VaultService.VaultService;
      const project = yield* makeProject({
        "Inbox.md": "# Inbox\n",
        "ideas/Free energy.markdown": "Notes\n",
        "ideas/diagram.png": new Uint8Array([1, 2, 3]),
        ".obsidian/workspace.md": "{}",
        ".trash/Old.md": "gone",
        ".hidden.md": "secret",
        "credentials/token.md": "secret",
        "Site.app/Contents/readme.md": "inside a package",
      });
      yield* fileSystem.makeDirectory(project.at("empty/nested"), { recursive: true });

      const index = yield* vault.index({ projectId: project.projectId });

      expect(index.projectId).toBe(project.projectId);
      expect(index.root).toBe(project.root);
      expect(index.notes.map((note) => [note.path, note.title, note.sizeBytes])).toEqual([
        ["Inbox.md", "Inbox", 8],
        ["ideas/Free energy.markdown", "Free energy", 6],
      ]);
      expect(index.notes.every((note) => note.modifiedAt !== null)).toBe(true);
      expect(index.folders).toEqual(["empty", "empty/nested", "ideas"]);
      expect(index.truncated).toBe(false);
      expect(index.warnings).toEqual(["Left out 1 symbolic links and packages."]);
    }),
  );

  it.effect.skipIf(!symlinksSupported)("never follows a symbolic link", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const vault = yield* VaultService.VaultService;
      const outside = yield* makeProject({ "secret.md": "outside the vault" }, { vault: false });
      const project = yield* makeProject({ "Real.md": "real" });
      yield* fileSystem.symlink(outside.at("secret.md"), project.at("link.md"));
      yield* fileSystem.symlink(outside.root, project.at("linked"));

      const index = yield* vault.index({ projectId: project.projectId });
      expect(index.notes.map((note) => note.path)).toEqual(["Real.md"]);
      expect(index.folders).toEqual([]);
      expect(index.warnings).toEqual(["Left out 2 symbolic links and packages."]);

      const input = { projectId: project.projectId };
      const refusals = yield* Effect.all([
        Effect.flip(vault.readNote({ ...input, path: "link.md" })),
        Effect.flip(vault.readNote({ ...input, path: "linked/secret.md" })),
        Effect.flip(
          vault.writeNote({ ...input, path: "linked/new.md", text: "x", baseRevision: null }),
        ),
        Effect.flip(
          vault.writeNote({ ...input, path: "link.md", text: "x", baseRevision: sha256("") }),
        ),
        Effect.flip(
          vault.writeAttachment({ ...input, path: "linked/a.png", bytes: new Uint8Array([1]) }),
        ),
      ]);
      expect(refusals.map((error) => error.code)).toEqual(Array(5).fill("invalid_path"));
      expect(yield* fileSystem.exists(outside.at("new.md"))).toBe(false);
      expect(yield* fileSystem.exists(outside.at("a.png"))).toBe(false);
      expect(yield* fileSystem.readFileString(outside.at("secret.md"))).toBe("outside the vault");
    }),
  );

  it.effect.skipIf(!symlinksSupported)(
    "reads nothing through a folder swapped for a link after it was checked",
    () =>
      Effect.gen(function* () {
        const note = yield* withFolderSwapped(
          {
            vault: { "a/Secret.md": "inside" },
            outside: { "Secret.md": "outside the vault" },
            before: "open",
          },
          (vault, projectId) => Effect.flip(vault.readNote({ projectId, path: "a/Secret.md" })),
        );
        expect(note.result.code).toBe("invalid_path");

        const listed = yield* withFolderSwapped(
          {
            vault: { "a/Inside.md": "- [ ] inside task\n", "Top.md": "top" },
            outside: { "Leak.md": "- [ ] outside task\n" },
            before: "list",
            named: "a",
          },
          (vault, projectId) => vault.index({ projectId }),
        );
        expect(listed.result.notes.map((entry) => entry.path)).toEqual(["Top.md"]);
        expect(listed.result.folders).toEqual([]);
        expect(listed.result.tasks).toEqual([]);

        const loaded = yield* withFolderSwapped(
          {
            vault: { "a/Inside.md": "- [ ] inside task\n" },
            outside: { "Inside.md": "- [ ] outside task\n" },
            before: "open",
          },
          (vault, projectId) => vault.index({ projectId }),
        );
        expect(loaded.result.notes).toEqual([]);
        expect(loaded.result.tasks).toEqual([]);

        // The scan reads the note first; the swap comes as the search reads it again.
        const searched = yield* withFolderSwapped(
          {
            vault: { "a/Inside.md": "an inside line\n" },
            outside: { "Inside.md": "an outside line\n" },
            before: "open",
            nth: 2,
          },
          (vault, projectId) => vault.search({ projectId, query: "line" }),
        );
        expect(searched.result.matches).toEqual([]);
      }),
  );

  it.effect.skipIf(!symlinksSupported)(
    "writes nothing through a folder swapped for a link after it was checked",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const inside = { "a/Note.md": "inside" };
        const revision = sha256("inside");
        const stranger = { "Note.md": "outside the vault" };

        for (const before of ["stage", "place"] as const) {
          const created = yield* withFolderSwapped(
            { vault: inside, outside: stranger, before },
            (vault, projectId) =>
              Effect.flip(
                vault.writeNote({ projectId, path: "a/New.md", text: "new", baseRevision: null }),
              ),
          );
          expect([before, created.result.code]).toEqual([before, "invalid_path"]);

          const replaced = yield* withFolderSwapped(
            { vault: inside, outside: stranger, before },
            (vault, projectId) =>
              Effect.flip(
                vault.writeNote({
                  projectId,
                  path: "a/Note.md",
                  text: "replaced",
                  baseRevision: revision,
                }),
              ),
          );
          expect([before, replaced.result.code]).toEqual([before, "invalid_path"]);
          expect(yield* fileSystem.readFileString(replaced.parked("Note.md"))).toBe("inside");
        }

        const madeFolder = yield* withFolderSwapped(
          { vault: inside, outside: stranger, before: "mkdir" },
          (vault, projectId) =>
            Effect.flip(vault.createNote({ projectId, folder: "a/deep/er", title: "New" })),
        );
        expect(madeFolder.result.code).toBe("invalid_path");

        const attached = yield* withFolderSwapped(
          { vault: inside, outside: stranger, before: "stage" },
          (vault, projectId) =>
            Effect.flip(
              vault.writeAttachment({ projectId, path: "a/page.png", bytes: new Uint8Array([1]) }),
            ),
        );
        expect(attached.result.code).toBe("invalid_path");

        // Into the swapped folder, out of it, and within it.
        const renames = [
          { path: "Top.md", newPath: "a/Moved.md", kept: "Top.md", absent: "Moved.md" },
          { path: "a/Note.md", newPath: "Moved.md", kept: null, absent: "Moved.md" },
          { path: "a/Note.md", newPath: "a/Other.md", kept: null, absent: "Other.md" },
        ];
        for (const { path, newPath, kept, absent } of renames) {
          const renamed = yield* withFolderSwapped(
            { vault: { ...inside, "Top.md": "top" }, outside: stranger, before: "place" },
            (vault, projectId) => Effect.flip(vault.renameNote({ projectId, path, newPath })),
          );
          expect([newPath, renamed.result.code]).toEqual([newPath, "invalid_path"]);
          expect(yield* fileSystem.exists(renamed.project.at(absent))).toBe(false);
          expect(yield* fileSystem.exists(renamed.parked(absent))).toBe(false);
          expect(yield* fileSystem.readFileString(renamed.parked("Note.md"))).toBe("inside");
          if (kept !== null) {
            expect(yield* fileSystem.readFileString(renamed.project.at(kept))).toBe("top");
          }
        }

        const deleted = yield* withFolderSwapped(
          { vault: inside, outside: stranger, before: "place" },
          (vault, projectId) =>
            Effect.flip(vault.deleteNote({ projectId, path: "a/Note.md", revision })),
        );
        expect(deleted.result.code).toBe("invalid_path");
        expect(yield* fileSystem.readDirectory(deleted.project.at(".trash"))).toEqual([]);
        expect(yield* fileSystem.readFileString(deleted.parked("Note.md"))).toBe("inside");
      }),
  );

  it.effect("reads no more than the size limit of a note that grows while it is read", () =>
    Effect.gen(function* () {
      // Far past what one read may allocate, and sparse, so it costs no disk.
      const grown = 2 ** 32;
      const growBeforeRead: BeforeUse = (use, absolutePath) =>
        use === "read" ? NodeFSP.truncate(absolutePath, grown) : Promise.resolve();
      const layerGrowing = VaultService.layerTest({ beforeUse: growBeforeRead });

      const read = yield* makeProject({ "Grows.md": "small" });
      const refused = yield* VaultService.VaultService.pipe(
        Effect.flatMap((vault) =>
          Effect.flip(vault.readNote({ projectId: read.projectId, path: "Grows.md" })),
        ),
        Effect.provide(layerGrowing),
      );
      expect(refused.code).toBe("too_large");

      const scanned = yield* makeProject({ "Grows.md": "small" });
      const index = yield* VaultService.VaultService.pipe(
        Effect.flatMap((vault) => vault.index({ projectId: scanned.projectId })),
        Effect.provide(layerGrowing),
      );
      expect(index.notes).toEqual([]);
      expect(index.warnings).toEqual(["Skipped Grows.md: larger than the note size limit."]);
    }),
  );

  it.effect("stops at the scan limits and says so", () =>
    Effect.gen(function* () {
      const vault = yield* VaultService.VaultService;
      const tooDeep = `${Array(VAULT_LIMITS.maximumDepth + 1)
        .fill("d")
        .join("/")}/Deep.md`;
      const project = yield* makeProject({
        "Kept.md": "kept",
        "Binary.md": new Uint8Array([0xff, 0xfe, 0x00]),
        "Huge.md": new Uint8Array(VAULT_LIMITS.maximumNoteBytes + 1).fill(0x61),
        [tooDeep]: "too deep",
      });

      const index = yield* vault.index({ projectId: project.projectId });

      expect(index.notes.map((note) => note.path)).toEqual(["Kept.md"]);
      expect(index.truncated).toBe(true);
      expect(index.warnings).toEqual([
        `Skipped ${Array(VAULT_LIMITS.maximumDepth + 1)
          .fill("d")
          .join("/")}: deeper than ${VAULT_LIMITS.maximumDepth} folders.`,
        "Skipped Binary.md: it is not a UTF-8 file.",
        "Skipped Huge.md: larger than the note size limit.",
      ]);

      const input = { projectId: project.projectId };
      expect((yield* Effect.flip(vault.readNote({ ...input, path: "Binary.md" }))).code).toBe(
        "not_utf8",
      );
      expect((yield* Effect.flip(vault.readNote({ ...input, path: "Huge.md" }))).code).toBe(
        "too_large",
      );
      const oversize = yield* Effect.flip(
        vault.writeNote({
          ...input,
          path: "New.md",
          text: "a".repeat(VAULT_LIMITS.maximumNoteBytes + 1),
          baseRevision: null,
        }),
      );
      expect(oversize.code).toBe("too_large");
    }),
  );

  it.effect("keeps a bounded number of links and tasks across all the notes of a scan", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const vault = yield* VaultService.VaultService;
      const scan = (root: string, cache = makeVaultScanCache()) =>
        Effect.promise((signal) => scanVault(root, cache, signal));

      // Each note is at its own limit; together they are past the scan's.
      const perNote = 2_000;
      const linking = yield* makeProject(
        Object.fromEntries(
          Array.from({ length: MAXIMUM_SCAN_LINKS / perNote + 1 }, (_, index) => [
            `${String(index).padStart(3, "0")}.md`,
            "[[Target]]\n".repeat(perNote),
          ]),
        ),
      );
      const links = (yield* scan(yield* fileSystem.realPath(linking.root))).notes.map(
        (note) => note.links.length,
      );
      expect(links.reduce((total, count) => total + count, 0)).toBe(MAXIMUM_SCAN_LINKS);
      expect(links.at(-1)).toBe(0);
      const linkIndex = yield* vault.index({ projectId: linking.projectId });
      expect(linkIndex.notes).toHaveLength(links.length);
      expect(linkIndex.truncated).toBe(true);
      expect(linkIndex.warnings).toEqual([
        `The vault index stopped at ${MAXIMUM_SCAN_LINKS} links between notes.`,
      ]);

      const tasks = "- [ ] task\n".repeat(8_000);
      const listing = yield* makeProject({ "A.md": tasks, "B.md": tasks, "C.md": tasks });
      const root = yield* fileSystem.realPath(listing.root);
      const cache = makeVaultScanCache();
      const first = yield* scan(root, cache);
      expect(first.notes.map((note) => note.checkboxes.length)).toEqual([8_000, 8_000, 4_000]);
      expect(first.tasks).toHaveLength(VAULT_LIMITS.maximumTasks);
      expect(first.truncated).toBe(true);
      expect(first.warnings).toEqual([
        `The task list stopped at ${VAULT_LIMITS.maximumTasks} tasks.`,
      ]);
      // A vault that did not change scans to the same object, cut notes included.
      expect(yield* scan(root, cache)).toBe(first);

      // Room freed by one note goes to the note that was cut short.
      yield* fileSystem.writeFileString(listing.at("A.md"), "no tasks\n");
      const second = yield* scan(root, cache);
      expect(second.notes.map((note) => note.checkboxes.length)).toEqual([0, 8_000, 8_000]);
      expect(second.truncated).toBe(false);
      expect(second.warnings).toEqual([]);
    }),
  );

  it.effect("reads a note with its links resolved and its backlinks", () =>
    Effect.gen(function* () {
      const vault = yield* VaultService.VaultService;
      const project = yield* makeProject({
        "Top.md": "top",
        "a/Note.md": "in a",
        "b/Note.md": "in b",
        "b/sub/Top.md": "nested top",
        "b/sub/From.md": [
          "[[Note]] is the nearest one",
          "[[a/Note|the other]] and [[Note#Heading]]",
          "![[TOP]] embeds the exact vault path",
          "[markdown](../../a/Note.md#part) and [web](https://example.com/x.md)",
          "[[Missing]] and ![[diagram.png]]",
          "`[[a/Note]]` is code",
          "```",
          "[[a/Note]]",
          "```",
          "[[#Local heading]]",
        ].join("\n"),
        "c/Other.md": "see [[b/Note]] twice [[b/Note|again]]\nand [[From]]",
      });
      const input = { projectId: project.projectId };

      const from = yield* vault.readNote({ ...input, path: "b/sub/From.md" });
      expect(from.note).toMatchObject({ path: "b/sub/From.md", title: "From" });
      expect(from.links).toEqual([
        { target: "Note", path: "b/Note.md", line: 1 },
        { target: "a/Note", path: "a/Note.md", line: 2 },
        { target: "Note#Heading", path: "b/Note.md", line: 2 },
        { target: "TOP", path: "Top.md", line: 3 },
        { target: "../../a/Note.md#part", path: "a/Note.md", line: 4 },
        { target: "Missing", path: null, line: 5 },
        { target: "diagram.png", path: null, line: 5 },
        { target: "#Local heading", path: "b/sub/From.md", line: 10 },
      ]);
      expect(from.backlinks).toEqual([
        { path: "c/Other.md", title: "Other", line: 2, excerpt: "and [[From]]" },
      ]);

      const inB = yield* vault.readNote({ ...input, path: "b/Note.md" });
      expect(inB.backlinks).toEqual([
        { path: "b/sub/From.md", title: "From", line: 1, excerpt: "[[Note]] is the nearest one" },
        {
          path: "b/sub/From.md",
          title: "From",
          line: 2,
          excerpt: "[[a/Note|the other]] and [[Note#Heading]]",
        },
        {
          path: "c/Other.md",
          title: "Other",
          line: 1,
          excerpt: "see [[b/Note]] twice [[b/Note|again]]",
        },
      ]);
      const inA = yield* vault.readNote({ ...input, path: "a/Note.md" });
      expect(inA.backlinks.map((backlink) => backlink.line)).toEqual([2, 4]);

      const missing = yield* Effect.flip(vault.readNote({ ...input, path: "a/Nowhere.md" }));
      expect(missing).toMatchObject({ code: "not_found", path: "a/Nowhere.md" });
    }),
  );

  it.effect("stores the exact bytes of a note and refuses a write from a stale revision", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const vault = yield* VaultService.VaultService;
      const project = yield* makeProject();
      const input = { projectId: project.projectId, path: "letters/Draft.md" };
      const text = "\uFEFFline one\r\nline two\r\n\r\nno final newline — ünïcode";

      const created = yield* vault.writeNote({ ...input, text, baseRevision: null });
      const stored = yield* fileSystem.readFile(project.at("letters/Draft.md"));
      expect(Buffer.from(stored).equals(Buffer.from(text, "utf8"))).toBe(true);
      expect(created.revision).toBe(sha256(stored));
      expect(created.text).toBe(text);
      expect((yield* vault.readNote(input)).text).toBe(text);

      const exists = yield* Effect.flip(vault.writeNote({ ...input, text, baseRevision: null }));
      expect(exists.code).toBe("already_exists");

      // Obsidian saves the note while this client still holds the old revision.
      yield* fileSystem.writeFileString(project.at("letters/Draft.md"), "edited elsewhere\n");
      const conflict = yield* Effect.flip(
        vault.writeNote({ ...input, text: "mine", baseRevision: created.revision }),
      );
      expect(conflict).toMatchObject({
        code: "conflict",
        path: "letters/Draft.md",
        currentRevision: sha256("edited elsewhere\n"),
      });
      expect(yield* fileSystem.readFileString(project.at("letters/Draft.md"))).toBe(
        "edited elsewhere\n",
      );

      const saved = yield* vault.writeNote({
        ...input,
        text: "mine\r\n",
        baseRevision: sha256("edited elsewhere\n"),
      });
      expect(saved.revision).toBe(sha256("mine\r\n"));
      expect(yield* fileSystem.readFileString(project.at("letters/Draft.md"))).toBe("mine\r\n");
      expect(yield* fileSystem.readDirectory(project.at("letters"))).toEqual(["Draft.md"]);

      yield* fileSystem.remove(project.at("letters/Draft.md"));
      const removed = yield* Effect.flip(
        vault.writeNote({ ...input, text: "back", baseRevision: saved.revision }),
      );
      expect(removed.code).toBe("conflict");
      expect(yield* fileSystem.exists(project.at("letters/Draft.md"))).toBe(false);
    }),
  );

  it.effect("creates a note only under a free, valid name", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const vault = yield* VaultService.VaultService;
      const project = yield* makeProject();
      const input = { projectId: project.projectId, folder: "ideas/new" };

      const created = yield* vault.createNote({ ...input, title: "Free energy" });
      expect(created.note.path).toBe("ideas/new/Free energy.md");
      expect(created.text).toBe("# Free energy\n");
      const withText = yield* vault.createNote({
        projectId: project.projectId,
        folder: "",
        title: "Plain.md",
        text: "",
      });
      expect(withText.note).toMatchObject({ path: "Plain.md", sizeBytes: 0 });
      expect(yield* fileSystem.readFileString(project.at("Plain.md"))).toBe("");

      const codes = yield* Effect.forEach(
        [
          { ...input, title: "Free energy" },
          { ...input, title: "free ENERGY" },
          { ...input, title: "a/b" },
          { ...input, title: ".hidden" },
          { ...input, title: "line\nbreak" },
          { ...input, folder: "../outside", title: "Escape" },
          { ...input, folder: ".obsidian", title: "Plugin" },
        ],
        (attempt) => Effect.flip(vault.createNote(attempt)).pipe(Effect.map((error) => error.code)),
      );
      expect(codes).toEqual([
        "already_exists",
        "already_exists",
        "invalid_name",
        "invalid_name",
        "invalid_name",
        "invalid_path",
        "invalid_path",
      ]);
    }),
  );

  it.effect("renames a note into new folders and refuses a taken name", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const vault = yield* VaultService.VaultService;
      const project = yield* makeProject({ "Draft.md": "draft", "Taken.md": "taken" });
      const input = { projectId: project.projectId };

      const taken = yield* Effect.flip(
        vault.renameNote({ ...input, path: "Draft.md", newPath: "Taken.md" }),
      );
      expect(taken).toMatchObject({ code: "already_exists", path: "Taken.md" });
      expect(yield* fileSystem.readFileString(project.at("Taken.md"))).toBe("taken");

      const moved = yield* vault.renameNote({
        ...input,
        path: "Draft.md",
        newPath: "archive/2026/Final.md",
      });
      expect(moved.note).toMatchObject({ path: "archive/2026/Final.md", title: "Final" });
      expect(moved.text).toBe("draft");
      expect(yield* fileSystem.exists(project.at("Draft.md"))).toBe(false);

      const respelled = yield* vault.renameNote({
        ...input,
        path: "archive/2026/Final.md",
        newPath: "archive/2026/FINAL.md",
      });
      expect(respelled.note.path).toBe("archive/2026/FINAL.md");
      expect(yield* fileSystem.readDirectory(project.at("archive/2026"))).toEqual(["FINAL.md"]);

      const gone = yield* Effect.flip(
        vault.renameNote({ ...input, path: "Draft.md", newPath: "Other.md" }),
      );
      expect(gone.code).toBe("not_found");
    }),
  );

  it.effect("deletes a note at the revision read by moving it to .trash", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const vault = yield* VaultService.VaultService;
      const project = yield* makeProject({ "Note.md": "first", "sub/Note.md": "second" });
      const input = { projectId: project.projectId };

      const stale = yield* Effect.flip(
        vault.deleteNote({ ...input, path: "Note.md", revision: sha256("other") }),
      );
      expect(stale).toMatchObject({ code: "conflict", currentRevision: sha256("first") });
      expect(yield* fileSystem.exists(project.at("Note.md"))).toBe(true);

      const first = yield* vault.deleteNote({
        ...input,
        path: "Note.md",
        revision: sha256("first"),
      });
      const second = yield* vault.deleteNote({
        ...input,
        path: "sub/Note.md",
        revision: sha256("second"),
      });
      expect(first.trashedPath).toBe(".trash/Note.md");
      expect(second.trashedPath).toBe(".trash/Note 2.md");
      expect(yield* fileSystem.readFileString(project.at(".trash/Note.md"))).toBe("first");
      expect(yield* fileSystem.readFileString(project.at(".trash/Note 2.md"))).toBe("second");
      expect((yield* vault.index(input)).notes).toEqual([]);

      const again = yield* Effect.flip(
        vault.deleteNote({ ...input, path: "Note.md", revision: sha256("first") }),
      );
      expect(again.code).toBe("not_found");
    }),
  );

  it.effect("lists tasks outside code and toggles one without touching another byte", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const vault = yield* VaultService.VaultService;
      const text = [
        "---",
        "tags: [ ] not a task",
        "---",
        "- [ ] buy milk",
        "* [x] done already",
        "  1. [X] nested and done",
        "- [ ]not a task without a space",
        "plain [ ] text",
        "```",
        "- [ ] inside a fence",
        "```",
        "~~~md",
        "- [x] inside another fence",
        "~~~",
        "<!-- - [ ] commented out -->",
        "- [ ] last one",
        "",
      ].join("\r\n");
      const project = yield* makeProject({ "Tasks.md": text });
      const path = "Tasks.md";
      const input = { projectId: project.projectId, path };
      const revision = sha256(text);

      const index = yield* vault.index({ projectId: project.projectId });
      expect(index.tasks).toEqual([
        { path, noteTitle: "Tasks", line: 4, text: "buy milk", completed: false, revision },
        { path, noteTitle: "Tasks", line: 5, text: "done already", completed: true, revision },
        { path, noteTitle: "Tasks", line: 6, text: "nested and done", completed: true, revision },
        { path, noteTitle: "Tasks", line: 16, text: "last one", completed: false, revision },
      ]);

      const notATask = yield* Effect.flip(
        vault.setTask({ ...input, line: 10, completed: true, revision }),
      );
      expect(notATask.code).toBe("conflict");

      const toggled = yield* vault.setTask({ ...input, line: 16, completed: true, revision });
      const expected = text.replace("- [ ] last one", "- [x] last one");
      expect(toggled.text).toBe(expected);
      expect(toggled.revision).toBe(sha256(expected));
      expect(yield* fileSystem.readFileString(project.at("Tasks.md"))).toBe(expected);

      const stale = yield* Effect.flip(
        vault.setTask({ ...input, line: 4, completed: true, revision }),
      );
      expect(stale).toMatchObject({ code: "conflict", currentRevision: toggled.revision });
      expect(yield* fileSystem.readFileString(project.at("Tasks.md"))).toBe(expected);

      const unchecked = yield* vault.setTask({
        ...input,
        line: 5,
        completed: false,
        revision: toggled.revision,
      });
      expect(unchecked.text).toBe(expected.replace("* [x] done already", "* [ ] done already"));
      const tasks = (yield* vault.index({ projectId: project.projectId })).tasks;
      expect(tasks.map((task) => [task.line, task.completed, task.revision])).toEqual([
        [4, false, unchecked.revision],
        [5, false, unchecked.revision],
        [6, true, unchecked.revision],
        [16, true, unchecked.revision],
      ]);
    }),
  );

  it.effect("searches titles and lines without regard to case", () =>
    Effect.gen(function* () {
      const vault = yield* VaultService.VaultService;
      const project = yield* makeProject({
        "Energy budget.md": "---\ntags: x\n---\n\nFirst real line\nsecond",
        "notes/Physics.md": "intro\nFree ENERGY is (a+b)*c here\nenergy again",
        "notes/Unrelated.md": "nothing to see",
        ".obsidian/energy.md": "hidden energy",
      });
      const input = { projectId: project.projectId };

      const found = yield* vault.search({ ...input, query: "energy" });
      expect(found).toEqual({
        truncated: false,
        matches: [
          {
            path: "Energy budget.md",
            title: "Energy budget",
            line: null,
            excerpt: "First real line",
          },
          {
            path: "notes/Physics.md",
            title: "Physics",
            line: 2,
            excerpt: "Free ENERGY is (a+b)*c here",
          },
          { path: "notes/Physics.md", title: "Physics", line: 3, excerpt: "energy again" },
        ],
      });

      const literal = yield* vault.search({ ...input, query: "(A+B)*C" });
      expect(literal.matches.map((match) => [match.path, match.line])).toEqual([
        ["notes/Physics.md", 2],
      ]);
      expect((yield* vault.search({ ...input, query: "absent" })).matches).toEqual([]);

      const limited = yield* vault.search({ ...input, query: "energy", limit: 2 });
      expect(limited.matches).toHaveLength(2);
      expect(limited.truncated).toBe(true);
    }),
  );

  it.effect("writes an attachment once and refuses other bytes at its path", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const vault = yield* VaultService.VaultService;
      const project = yield* makeProject({ "Note.md": "note" });
      const input = { projectId: project.projectId, path: "attachments/n1/page-001.png" };
      const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

      yield* vault.writeAttachment({ ...input, bytes: png });
      expect(Array.from(yield* fileSystem.readFile(project.at(input.path)))).toEqual(
        Array.from(png),
      );
      yield* vault.writeAttachment({ ...input, bytes: png });

      const codes = yield* Effect.forEach(
        [
          { ...input, bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) },
          { ...input, bytes: new Uint8Array([1]) },
          { ...input, path: "Note.md", bytes: png },
          { ...input, path: "attachments/New.md", bytes: png },
          { ...input, path: ".obsidian/page.png", bytes: png },
          { ...input, path: "../page.png", bytes: png },
        ],
        (attempt) =>
          Effect.flip(vault.writeAttachment(attempt)).pipe(Effect.map((error) => error.code)),
      );
      expect(codes).toEqual([
        "already_exists",
        "already_exists",
        "invalid_path",
        "invalid_path",
        "invalid_path",
        "invalid_path",
      ]);
      expect(Array.from(yield* fileSystem.readFile(project.at(input.path)))).toEqual(
        Array.from(png),
      );
      // Only notes are indexed, and the staging file is gone.
      expect((yield* vault.index({ projectId: project.projectId })).notes).toHaveLength(1);
      expect(yield* fileSystem.readDirectory(project.at("attachments/n1"))).toEqual([
        "page-001.png",
      ]);
    }),
  );

  it.effect("refuses a project that is not a vault and reports a missing root", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const vault = yield* VaultService.VaultService;
      const project = yield* makeProject({ "Note.md": "note" }, { vault: false });
      const input = { projectId: project.projectId, path: "Note.md" };
      const revision = sha256("note");

      const errors = yield* Effect.all([
        Effect.flip(vault.index(input)),
        Effect.flip(Stream.runHead(vault.subscribeIndex(input))),
        Effect.flip(vault.readNote(input)),
        Effect.flip(vault.writeNote({ ...input, text: "x", baseRevision: revision })),
        Effect.flip(vault.createNote({ ...input, folder: "", title: "New" })),
        Effect.flip(vault.renameNote({ ...input, newPath: "Moved.md" })),
        Effect.flip(vault.deleteNote({ ...input, revision })),
        Effect.flip(vault.search({ ...input, query: "note" })),
        Effect.flip(vault.setTask({ ...input, line: 1, completed: true, revision })),
        Effect.flip(vault.writeAttachment({ ...input, path: "a.png", bytes: new Uint8Array(1) })),
        Effect.flip(vault.index({ projectId: ProjectId.make("vault-test-unknown") })),
      ]);
      expect(errors.map((error) => error.code)).toEqual(Array(11).fill("not_a_vault"));
      expect(yield* fileSystem.readDirectory(project.root)).toEqual(["Note.md"]);

      const removed = yield* makeProject({ "Note.md": "note" });
      projectRoots.set(removed.projectId, removed.at("no such folder"));
      const unavailable = yield* Effect.all([
        Effect.flip(vault.index({ projectId: removed.projectId })),
        Effect.flip(vault.readNote({ projectId: removed.projectId, path: "Note.md" })),
      ]);
      expect(unavailable.map((error) => error.code)).toEqual(["unavailable", "unavailable"]);
    }),
  );

  it.effect("refuses paths that leave the vault or name hidden files", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const vault = yield* VaultService.VaultService;
      const project = yield* makeProject({ "a/Note.md": "note", ".obsidian/app.md": "{}" });
      const input = { projectId: project.projectId };
      const outside = path.join(path.dirname(project.root), "vault-test-escape.md");

      const paths = [
        "../vault-test-escape.md",
        "a/../../vault-test-escape.md",
        "a/./Note.md",
        "a//Note.md",
        "/a/Note.md",
        outside,
        "a\\Note.md",
        ".obsidian/app.md",
        "a/.Note.md",
        "a/No\u0000te.md",
        "a/Note.txt",
        "a",
        `${"long/".repeat(120)}Note.md`,
      ];
      for (const candidate of paths) {
        const read = yield* Effect.flip(vault.readNote({ ...input, path: candidate }));
        const written = yield* Effect.flip(
          vault.writeNote({ ...input, path: candidate, text: "x", baseRevision: null }),
        );
        expect([candidate, read.code, written.code]).toEqual([
          candidate,
          "invalid_path",
          "invalid_path",
        ]);
      }
      expect(yield* fileSystem.exists(outside)).toBe(false);
    }),
  );

  /** A subscriber gets the vault's index, then a new one once an outside writer adds a note. */
  const seesAnOutsideWrite = Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const vault = yield* VaultService.VaultService;
    const project = yield* makeProject({ "Existing.md": "- [ ] old task\n" });
    const subscribed = yield* Deferred.make<ReadonlyArray<string>>();

    const next = yield* vault.subscribeIndex({ projectId: project.projectId }).pipe(
      Stream.tap((index) =>
        Deferred.succeed(
          subscribed,
          index.notes.map((note) => note.path),
        ),
      ),
      Stream.filter((index) => index.notes.length === 2),
      Stream.runHead,
      Effect.forkScoped,
    );
    expect(yield* Deferred.await(subscribed)).toEqual(["Existing.md"]);

    // An agent or Obsidian writes straight to the folder.
    yield* fileSystem.makeDirectory(project.at("from agent"));
    yield* fileSystem.writeFileString(project.at("from agent/Report.md"), "- [x] new task\n");

    const index = Option.getOrThrow(yield* Fiber.join(next));
    expect(index.notes.map((note) => note.path)).toEqual(["Existing.md", "from agent/Report.md"]);
    expect(index.folders).toEqual(["from agent"]);
    expect(index.tasks.map((task) => [task.path, task.text, task.completed])).toEqual([
      ["Existing.md", "old task", false],
      ["from agent/Report.md", "new task", true],
    ]);
  });

  it.effect(
    "sends a subscriber a new index after something else writes a file",
    () => seesAnOutsideWrite,
  );

  it.effect("does so too where each folder needs its own watch", () =>
    seesAnOutsideWrite.pipe(
      Effect.provide(VaultService.layerTest({})),
      // Linux has no watch of a whole tree; watching folder by folder works everywhere.
      Effect.provideService(HostProcessPlatform, "linux"),
    ),
  );

  it.effect("watches only the folders a vault shows where each needs its own watch", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const project = yield* makeProject({
        "notes/sub/Deep.md": "deep",
        ".git/objects/pack/index.md": "git",
        ".obsidian/plugins/plugin.md": "{}",
        ".trash/Old.md": "old",
        "Site.app/Contents/readme.md": "inside a package",
      });
      const root = yield* fileSystem.realPath(project.root);
      const fake = makeFakeWatch();

      const first = yield* VaultService.VaultService.pipe(
        Effect.flatMap((vault) =>
          Stream.runHead(vault.subscribeIndex({ projectId: project.projectId })),
        ),
        Effect.provide(VaultService.layerTest({ watch: fake.watch })),
        // Linux has no watch of a whole tree, so there each folder gets its own.
        Effect.provideService(HostProcessPlatform, "linux"),
      );

      expect(Option.getOrThrow(first).folders).toEqual(["notes", "notes/sub"]);
      expect(fake.attached).toEqual(
        ["", "notes", "notes/sub"].map((folder) => ({
          folder: path.join(root, folder),
          recursive: false,
        })),
      );
      // They close with the last subscriber.
      expect(fake.watched()).toEqual([]);
    }),
  );
});

const watchedRoot = NodePath.resolve("/vault");

it.effect("a watch of the whole tree ignores what changes inside dot-folders", () =>
  Effect.gen(function* () {
    const fake = makeFakeWatch();
    const signal = yield* makeChangeSignal(watchedRoot, fake.watch);
    expect(fake.attached).toEqual([{ folder: watchedRoot, recursive: true }]);
    // A new watcher's first wait is its short one.
    const first = yield* signal.wait.pipe(Effect.forkScoped({ startImmediately: true }));
    yield* TestClock.adjust("750 millis");
    yield* Fiber.join(first);

    const waiting = yield* signal.wait.pipe(Effect.forkScoped({ startImmediately: true }));
    for (const filename of [
      ".git",
      ".git/index",
      ".obsidian/workspace.json",
      ".trash/Old.md",
      "notes/.base-vault-staged.tmp",
    ]) {
      fake.report(watchedRoot, filename);
    }
    // Long past the wait for an event to settle, short of the timed read.
    yield* TestClock.adjust("9 seconds");
    expect(waiting.pollUnsafe()).toBeUndefined();

    fake.report(watchedRoot, "notes/New.md");
    yield* TestClock.adjust("250 millis");
    yield* Fiber.join(waiting);
  }).pipe(Effect.provideService(HostProcessPlatform, "darwin")),
);

it.effect("folder-by-folder watches follow the folders named and ignore dot-entries", () =>
  Effect.gen(function* () {
    const fake = makeFakeWatch();
    const folder = (relative: string) => NodePath.join(watchedRoot, relative);
    const signal = yield* makeChangeSignal(watchedRoot, fake.watch);

    yield* signal.watchFolders(["a", "a/b"]);
    expect(fake.attached).toEqual(
      [watchedRoot, folder("a"), folder("a/b")].map((watched) => ({
        folder: watched,
        recursive: false,
      })),
    );
    yield* signal.watchFolders(["a"]);
    expect(fake.watched()).toEqual([watchedRoot, folder("a")]);

    // Placing a watch asks for one more read, in case the folder filled meanwhile.
    const first = yield* signal.wait.pipe(Effect.forkScoped({ startImmediately: true }));
    yield* TestClock.adjust("250 millis");
    yield* Fiber.join(first);

    const waiting = yield* signal.wait.pipe(Effect.forkScoped({ startImmediately: true }));
    fake.report(watchedRoot, ".git");
    fake.report(folder("a"), ".obsidian");
    yield* TestClock.adjust("9 seconds");
    expect(waiting.pollUnsafe()).toBeUndefined();

    fake.report(folder("a"), "New.md");
    yield* TestClock.adjust("250 millis");
    yield* Fiber.join(waiting);
  }).pipe(Effect.provideService(HostProcessPlatform, "linux")),
);

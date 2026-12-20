// @effect-diagnostics nodeBuiltinImport:off - fixtures hash bytes synchronously.
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  type Note,
  NoteBlobDigest,
  NoteHandoffId,
  NoteId,
  type NotePage,
  ProjectId,
  ThreadId,
  type VaultDocument,
  VaultError,
} from "@t3tools/contracts";
import { emptyNotePage } from "@t3tools/shared/baseNotes";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as VaultService from "../vault/VaultService.ts";
import * as NotesService from "./NotesService.ts";
import * as NotesThreadIntake from "./NotesThreadIntake.ts";

/** Wall-clock time the tests start at: tombstones and note timestamps are compared. */
export const TEST_NOW_MS = Date.parse("2026-11-01T12:00:00.000Z");

export const NOTE_A = NoteId.make("11111111-1111-4111-8111-111111111111");
export const NOTE_B = NoteId.make("22222222-2222-4222-8222-222222222222");
export const PAGE_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
export const PAGE_2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
export const HANDOFF_1 = NoteHandoffId.make("33333333-3333-4333-8333-333333333331");
export const HANDOFF_2 = NoteHandoffId.make("33333333-3333-4333-8333-333333333332");
export const VAULT_PROJECT = ProjectId.make("project-vault");
export const TARGET_PROJECT = ProjectId.make("project-research");
export const TARGET_DIRECTORY = "/Users/owner/research";

/** A 1x1 PNG header followed by `seed`, so two pages get different renders. */
export function pngBytes(seed: string): Uint8Array {
  return new Uint8Array([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...new TextEncoder().encode(seed),
  ]);
}

export function digestOf(bytes: Uint8Array): NoteBlobDigest {
  return NoteBlobDigest.make(NodeCrypto.createHash("sha256").update(bytes).digest("hex"));
}

export function page(id: string, index: number, overrides: Partial<NotePage> = {}): NotePage {
  return { ...emptyNotePage({ id, index }), ...overrides };
}

export function note(overrides: Partial<Note> = {}): Note {
  return {
    id: NOTE_A,
    title: "Free energy",
    created: "2026-10-30T09:00:00.000Z",
    updated: "2026-10-31T09:00:00.000Z",
    revision: 1,
    device: "iPad",
    text: "Typed **text**.",
    pages: [page(PAGE_1, 0)],
    ...overrides,
  };
}

/** What the fake threads saw, for assertions. */
export interface FakeThreads {
  readonly threads: Map<string, { readonly title: string; readonly messages: Map<string, string> }>;
  launches: number;
  sends: number;
  /** How many of the next sends, a launch's own included, fail after the thread exists. */
  failSends: number;
}

export function makeFakeThreads(): FakeThreads {
  return { threads: new Map(), launches: 0, sends: 0, failSends: 0 };
}

const sendFails = (state: FakeThreads) => {
  if (state.failSends === 0) return false;
  state.failSends -= 1;
  return true;
};

/** Threads held in memory: a launch creates `thread-N`, and sends can be made to fail. */
const layerFakeIntake = (state: FakeThreads) =>
  Layer.succeed(
    NotesThreadIntake.NotesThreadIntake,
    NotesThreadIntake.NotesThreadIntake.of({
      thread: (threadId) =>
        Effect.sync(() => {
          const thread = state.threads.get(threadId);
          return thread === undefined ? null : { threadId, title: thread.title };
        }),
      delivered: ({ handoffId, threadId }) =>
        Effect.sync(() => state.threads.get(threadId)?.messages.has(handoffId) === true),
      send: ({ handoffId, threadId, text }) =>
        Effect.suspend(() => {
          state.sends += 1;
          const thread = state.threads.get(threadId);
          if (thread === undefined) {
            return Effect.fail(
              new NotesThreadIntake.NotesThreadIntakeError({ reason: "thread_not_found" }),
            );
          }
          if (sendFails(state)) {
            return Effect.fail(
              new NotesThreadIntake.NotesThreadIntakeError({
                reason: "refused",
                subject: "The provider is signed out.",
              }),
            );
          }
          thread.messages.set(handoffId, text);
          return Effect.void;
        }),
      launch: ({ handoffId, title, text }) =>
        Effect.suspend(() => {
          state.launches += 1;
          const threadId = ThreadId.make(`thread-${state.launches}`);
          const messages = new Map<string, string>();
          state.threads.set(threadId, { title, messages });
          if (sendFails(state)) {
            return Effect.fail(
              new NotesThreadIntake.NotesThreadIntakeError({
                reason: "refused",
                subject: "The provider is signed out.",
                threadId,
              }),
            );
          }
          messages.set(handoffId, text);
          return Effect.succeed({ threadId, title });
        }),
      resolveDeviceTarget: (create) =>
        create.dir === TARGET_DIRECTORY
          ? Effect.succeed({
              type: "new-thread" as const,
              projectId: TARGET_PROJECT,
              title: create.name,
            })
          : Effect.fail(
              new NotesThreadIntake.NotesThreadIntakeError({
                reason: "directory_not_a_project",
                subject: create.dir,
              }),
            ),
    }),
  );

/** One vault's files, held in memory. */
export interface FakeVault {
  readonly notes: Map<string, string>;
  readonly attachments: Map<string, Uint8Array>;
}

export function makeFakeVault(): FakeVault {
  return { notes: new Map(), attachments: new Map() };
}

const revisionOf = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

const documentAt = (path: string, text: string): VaultDocument => ({
  note: {
    path,
    title: path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, ""),
    modifiedAt: null,
    sizeBytes: new TextEncoder().encode(text).byteLength,
  },
  text,
  revision: revisionOf(text),
  links: [],
  backlinks: [],
});

const unused = (method: string) => () => Effect.die(`FakeVault.${method} is not used by notes`);

/** A vault with the write rules the export relies on: no silent overwrite of a note or an attachment. */
const layerFakeVault = (state: FakeVault) =>
  Layer.succeed(
    VaultService.VaultService,
    VaultService.VaultService.of({
      index: unused("index"),
      subscribeIndex: () => Stream.die("FakeVault.subscribeIndex is not used by notes"),
      createNote: unused("createNote"),
      renameNote: unused("renameNote"),
      deleteNote: unused("deleteNote"),
      setTask: unused("setTask"),
      readNote: ({ path }) =>
        Effect.suspend(() => {
          const text = state.notes.get(path);
          return text === undefined
            ? Effect.fail(new VaultError({ code: "not_found", message: "No such note.", path }))
            : Effect.succeed(documentAt(path, text));
        }),
      writeNote: ({ path, text, baseRevision }) =>
        Effect.suspend(() => {
          const current = state.notes.get(path);
          if (baseRevision === null && current !== undefined) {
            return Effect.fail(
              new VaultError({ code: "already_exists", message: "The note exists.", path }),
            );
          }
          if (
            baseRevision !== null &&
            (current === undefined || revisionOf(current) !== baseRevision)
          ) {
            return Effect.fail(
              new VaultError({ code: "conflict", message: "The note changed.", path }),
            );
          }
          state.notes.set(path, text);
          return Effect.succeed(documentAt(path, text));
        }),
      search: ({ query }) =>
        Effect.sync(() => ({
          matches: Array.from(state.notes)
            .filter(([, text]) => text.includes(query))
            .map(([path]) => ({ path, title: path, line: 1, excerpt: query })),
          truncated: false,
        })),
      writeAttachment: ({ path, bytes }) =>
        Effect.suspend(() => {
          const current = state.attachments.get(path);
          if (current !== undefined && Buffer.compare(current, bytes) !== 0) {
            return Effect.fail(
              new VaultError({ code: "already_exists", message: "Another file is there.", path }),
            );
          }
          // The store hands over a Node Buffer; tests compare plain bytes.
          state.attachments.set(path, new Uint8Array(bytes));
          return Effect.void;
        }),
    }),
  );

/** The file system below, which refuses a hard link when `hardLinks` is false, as a volume without them does. */
const layerLibraryFileSystem = (hardLinks: boolean) =>
  Layer.effect(
    FileSystem.FileSystem,
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      if (hardLinks) return fileSystem;
      return {
        ...fileSystem,
        link: (_fromPath: string, toPath: string) =>
          Effect.fail(
            PlatformError.systemError({
              _tag: "Unknown",
              module: "FileSystem",
              method: "link",
              syscall: "link",
              description: "EXDEV: cross-device link not permitted",
              pathOrDescriptor: toPath,
            }),
          ),
      };
    }),
  );

/** `NotesService` over a temporary state directory, with fake threads and a fake vault. */
export const layerNotesTest = (
  input: {
    readonly threads?: FakeThreads;
    readonly vault?: FakeVault;
    /** False keeps the library on a volume that cannot hard-link. */
    readonly hardLinks?: boolean;
  } = {},
) =>
  NotesService.layer.pipe(
    Layer.provide(layerFakeIntake(input.threads ?? makeFakeThreads())),
    Layer.provide(layerFakeVault(input.vault ?? makeFakeVault())),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(layerLibraryFileSystem(input.hardLinks ?? true)),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-base-notes-test-" })),
    Layer.provideMerge(NodeServices.layer),
  );

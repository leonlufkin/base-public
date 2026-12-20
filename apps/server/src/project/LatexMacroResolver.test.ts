import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import { clearLatexMacroCache, resolveProjectLatexMacros } from "./LatexMacroResolver.ts";

it.layer(NodeServices.layer)("LatexMacroResolver", (it) => {
  it.effect(
    "loads personal texmf math.sty through symlinks and overlays project-local .tex macros",
    () =>
      Effect.gen(function* () {
        clearLatexMacroCache();
        const fileSystem = yield* FileSystem.FileSystem;
        const pathService = yield* Path.Path;

        const realTexmf = yield* fileSystem.makeTempDirectoryScoped({ prefix: "texmf-real-" });
        const symlinkContainer = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "texmf-link-",
        });
        const texmfLink = pathService.join(symlinkContainer, "texmf");
        yield* fileSystem.symlink(realTexmf, texmfLink);

        const localLatexDir = pathService.join(realTexmf, "tex", "latex", "local");
        yield* fileSystem.makeDirectory(localLatexDir, { recursive: true });
        yield* fileSystem.writeFileString(
          pathService.join(localLatexDir, "math.sty"),
          String.raw`
\ProvidesPackage{math}
\DeclareMathOperator{\E}{\mathbb{E}}
\DeclareMathOperator{\VV}{\mathcal{V}}
\DeclareMathOperator{\PR}{\mathbbm{P}}
\DeclarePairedDelimiter\norm{\lVert}{\rVert}
\newcommand{\notiff}{\mathrel{{\ooalign{\hidewidth$\not\phantom{"}$\hidewidth\cr$\iff$}}}}
\newcommand{\Sfar}{S_{\mathrm{default}}}
`,
        );

        const projectDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "latex-project-" });
        yield* fileSystem.writeFileString(
          pathService.join(projectDir, "paper.tex"),
          String.raw`
\documentclass{article}
\usepackage{math}
\input{defs}
\newcommand{\Sfar}{S_{\mathrm{far}}}
\newcommand{\FG}{\mathrm{FG}}
\begin{document}
$\E[X]$
\end{document}
`,
        );
        yield* fileSystem.writeFileString(
          pathService.join(projectDir, "defs.tex"),
          String.raw`\newcommand{\Snear}{S_{\mathrm{near}}}`,
        );

        const macros = yield* resolveProjectLatexMacros(projectDir, {
          texmfRoots: [texmfLink],
          bypassCache: true,
        });

        expect(macros["\\E"]).toBe("\\mathbb{E}");
        expect(macros["\\VV"]).toBe("\\mathcal{V}");
        expect(macros["\\PR"]).toBe("\\mathbb{P}");
        expect(macros["\\notiff"]).toBe("\\not\\iff");
        expect(macros["\\norm"]).toBe("\\@ifstar{\\pdstar@norm}{\\pdplain@norm}");
        // Project definitions override texmf baseline and include \input files
        expect(macros["\\Sfar"]).toBe("S_{\\mathrm{far}}");
        expect(macros["\\Snear"]).toBe("S_{\\mathrm{near}}");
        expect(macros["\\FG"]).toBe("\\mathrm{FG}");
      }),
  );

  it.effect(
    "follows symlinked .sty files and directories inside personal texmf pointing outside texmf",
    () =>
      Effect.gen(function* () {
        clearLatexMacroCache();
        const fileSystem = yield* FileSystem.FileSystem;
        const pathService = yield* Path.Path;

        const externalWritingDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "external-writing-",
        });
        yield* fileSystem.writeFileString(
          pathService.join(externalWritingDir, "math.sty"),
          String.raw`
\ProvidesPackage{math}
\newcommand{\VV}{\mathcal{V}}
\newcommand{\Cov}{\operatorname{Cov}}
`,
        );
        const externalExtraDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "external-extra-",
        });
        yield* fileSystem.writeFileString(
          pathService.join(externalExtraDir, "extra.sty"),
          String.raw`\newcommand{\KL}{D_{\mathrm{KL}}}`,
        );

        const texmfDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "texmf-symlinks-" });
        const writingDir = pathService.join(texmfDir, "tex", "latex", "writing");
        yield* fileSystem.makeDirectory(writingDir, { recursive: true });
        yield* fileSystem.symlink(
          pathService.join(externalWritingDir, "math.sty"),
          pathService.join(writingDir, "math.sty"),
        );
        yield* fileSystem.symlink(
          externalExtraDir,
          pathService.join(texmfDir, "tex", "latex", "extra"),
        );

        const projectDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "uses-extra-" });
        yield* fileSystem.writeFileString(
          pathService.join(projectDir, "main.tex"),
          String.raw`\usepackage{extra}`,
        );

        const macros = yield* resolveProjectLatexMacros(projectDir, {
          texmfRoots: [texmfDir],
          bypassCache: true,
        });

        expect(macros["\\VV"]).toBe("\\mathcal{V}");
        expect(macros["\\Cov"]).toBe("\\operatorname{Cov}");
        expect(macros["\\KL"]).toBe("D_{\\mathrm{KL}}");
      }),
  );

  it.effect(
    "discovers root-level project .tex files before subdirectories and rejects project symlinks escaping cwd",
    () =>
      Effect.gen(function* () {
        clearLatexMacroCache();
        const fileSystem = yield* FileSystem.FileSystem;
        const pathService = yield* Path.Path;

        const projectDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "bfs-project-" });
        const archiveDir = pathService.join(projectDir, "a_archive");
        yield* fileSystem.makeDirectory(archiveDir, { recursive: true });
        for (let index = 0; index < 70; index += 1) {
          yield* fileSystem.writeFileString(
            pathService.join(archiveDir, `draft_${String(index).padStart(2, "0")}.tex`),
            String.raw`\newcommand{\Draft${index}}{${index}}`,
          );
        }
        yield* fileSystem.writeFileString(
          pathService.join(projectDir, "z_root_paper.tex"),
          String.raw`\newcommand{\FG}{\mathrm{FG}}`,
        );

        const outsideDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "outside-cwd-" });
        yield* fileSystem.writeFileString(
          pathService.join(outsideDir, "secret.tex"),
          String.raw`\newcommand{\Secret}{leaked}`,
        );
        yield* fileSystem.symlink(
          pathService.join(outsideDir, "secret.tex"),
          pathService.join(projectDir, "a_escape.tex"),
        );

        const macros = yield* resolveProjectLatexMacros(projectDir, {
          texmfRoots: [],
          bypassCache: true,
        });

        expect(macros["\\FG"]).toBe("\\mathrm{FG}");
        expect(macros["\\Secret"]).toBeUndefined();
      }),
  );

  it.effect("resolves cwd-relative \\input targets from nested project .tex files", () =>
    Effect.gen(function* () {
      clearLatexMacroCache();
      const fileSystem = yield* FileSystem.FileSystem;
      const pathService = yield* Path.Path;

      const projectDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "nested-input-" });
      const paperDir = pathService.join(projectDir, "papers");
      const deepSharedDir = pathService.join(projectDir, "a", "b", "c");
      yield* fileSystem.makeDirectory(paperDir, { recursive: true });
      yield* fileSystem.makeDirectory(deepSharedDir, { recursive: true });
      yield* fileSystem.writeFileString(
        pathService.join(paperDir, "main.tex"),
        String.raw`\input{a/b/c/shared_macros}`,
      );
      yield* fileSystem.writeFileString(
        pathService.join(deepSharedDir, "shared_macros.tex"),
        String.raw`\newcommand{\DeepMacro}{\mathcal{D}}`,
      );

      const macros = yield* resolveProjectLatexMacros(projectDir, {
        texmfRoots: [],
        bypassCache: true,
      });

      expect(macros["\\DeepMacro"]).toBe("\\mathcal{D}");
    }),
  );

  it.effect("still loads baseline math.sty when cwd has no .tex files", () =>
    Effect.gen(function* () {
      clearLatexMacroCache();
      const fileSystem = yield* FileSystem.FileSystem;
      const pathService = yield* Path.Path;

      const texmfDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "texmf-base-" });
      const localLatexDir = pathService.join(texmfDir, "tex", "latex");
      yield* fileSystem.makeDirectory(localLatexDir, { recursive: true });
      yield* fileSystem.writeFileString(
        pathService.join(localLatexDir, "math.sty"),
        String.raw`\DeclareMathOperator{\E}{\mathbb{E}}`,
      );

      const emptyProject = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "non-latex-project-",
      });
      const macros = yield* resolveProjectLatexMacros(emptyProject, {
        texmfRoots: [texmfDir],
        bypassCache: true,
      });

      expect(macros).toEqual({ "\\E": "\\mathbb{E}" });
    }),
  );

  it.effect("does not cache empty results when filesystem access fails with EPERM", () =>
    Effect.gen(function* () {
      clearLatexMacroCache();
      const realFs = yield* FileSystem.FileSystem;
      const pathService = yield* Path.Path;

      const projectDir = yield* realFs.makeTempDirectoryScoped({ prefix: "latex-eperm-" });
      yield* realFs.writeFileString(
        pathService.join(projectDir, "paper.tex"),
        String.raw`\newcommand{\Sfar}{S_{\mathrm{far}}}`,
      );

      let denyAccess = true;
      const gatedFs = FileSystem.makeNoop({
        ...realFs,
        readDirectory: (dirPath, options) =>
          denyAccess && dirPath === projectDir
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "FileSystem",
                  method: "readDirectory",
                  pathOrDescriptor: dirPath,
                  cause: Object.assign(
                    new Error(`EPERM: operation not permitted, scandir '${dirPath}'`),
                    {
                      code: "EPERM",
                    },
                  ),
                }),
              )
            : realFs.readDirectory(dirPath, options),
      });

      const first = yield* resolveProjectLatexMacros(projectDir, {
        now: () => 1_000,
      }).pipe(Effect.provideService(FileSystem.FileSystem, gatedFs));
      expect(first["\\Sfar"]).toBeUndefined();

      denyAccess = false;
      const second = yield* resolveProjectLatexMacros(projectDir, {
        now: () => 1_500,
      }).pipe(Effect.provideService(FileSystem.FileSystem, gatedFs));
      expect(second["\\Sfar"]).toBe("S_{\\mathrm{far}}");
    }),
  );
});

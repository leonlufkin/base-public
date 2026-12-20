import { XIcon } from "lucide-react";
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

export interface PdfSplitPaneDescriptor {
  readonly relativePath: string;
  readonly absolutePath: string;
}

function fileBasename(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index >= 0 ? path.slice(index + 1) : path;
}

const MIN_PANE_FRACTION = 0.18;

export function PdfSplitWorkspace(props: {
  readonly panes: ReadonlyArray<PdfSplitPaneDescriptor>;
  readonly onClosePane: (relativePath: string) => void;
  readonly renderPane: (pane: PdfSplitPaneDescriptor) => ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const paneCount = props.panes.length;
  const [ratios, setRatios] = useState<number[]>(() =>
    Array.from({ length: paneCount }, () => 1 / Math.max(1, paneCount)),
  );

  useEffect(() => {
    setRatios((current) =>
      current.length === paneCount
        ? current
        : Array.from({ length: paneCount }, () => 1 / Math.max(1, paneCount)),
    );
  }, [paneCount]);

  const effectiveRatios =
    ratios.length === paneCount
      ? ratios
      : Array.from({ length: paneCount }, () => 1 / Math.max(1, paneCount));

  const startResize = useCallback(
    (dividerIndex: number, startClientX: number) => {
      const container = containerRef.current;
      if (!container) return;
      const totalWidth = container.clientWidth;
      if (totalWidth <= 0) return;
      const initial = [...effectiveRatios];
      const leftInitial = initial[dividerIndex] ?? 0.5;
      const rightInitial = initial[dividerIndex + 1] ?? 0.5;
      const combined = leftInitial + rightInitial;

      const onPointerMove = (event: PointerEvent) => {
        const deltaFraction = (event.clientX - startClientX) / totalWidth;
        const minFraction = Math.min(MIN_PANE_FRACTION, combined / 2);
        const nextLeft = Math.min(
          combined - minFraction,
          Math.max(minFraction, leftInitial + deltaFraction),
        );
        const nextRight = combined - nextLeft;
        const next = [...initial];
        next[dividerIndex] = nextLeft;
        next[dividerIndex + 1] = nextRight;
        setRatios(next);
      };

      const onPointerUp = () => {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerUp);
      };

      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerUp);
    },
    [effectiveRatios],
  );

  const resetEqualWidths = useCallback(() => {
    setRatios(Array.from({ length: paneCount }, () => 1 / Math.max(1, paneCount)));
  }, [paneCount]);

  return (
    <div
      ref={containerRef}
      data-pdf-split-workspace="true"
      className="flex min-h-0 flex-1 flex-row overflow-hidden"
    >
      {props.panes.map((pane, index) => {
        const fraction = effectiveRatios[index] ?? 1 / Math.max(1, paneCount);
        const name = fileBasename(pane.relativePath);
        return (
          <Fragment key={pane.absolutePath}>
            <section
              aria-label={`PDF pane: ${name}`}
              data-pdf-split-pane={pane.relativePath}
              className="flex min-h-0 min-w-0 flex-col overflow-hidden"
              style={{ flex: `${fraction} 1 0%` }}
            >
              <div className="flex h-7 shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-background/95 px-2.5">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span className="min-w-0 truncate text-2xs font-medium text-foreground">
                        {name}
                      </span>
                    }
                  />
                  <TooltipPopup side="bottom">{pane.relativePath}</TooltipPopup>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Close ${name} pane`}
                        onClick={() => props.onClosePane(pane.relativePath)}
                      >
                        <XIcon className="size-3" />
                      </Button>
                    }
                  />
                  <TooltipPopup side="bottom">Close pane</TooltipPopup>
                </Tooltip>
              </div>
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                {props.renderPane(pane)}
              </div>
            </section>
            {index < paneCount - 1 ? (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize PDF panes"
                tabIndex={0}
                onPointerDown={(event) => {
                  event.preventDefault();
                  startResize(index, event.clientX);
                }}
                onDoubleClick={resetEqualWidths}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                  event.preventDefault();
                  const delta = event.key === "ArrowLeft" ? -0.05 : 0.05;
                  setRatios((current) => {
                    const next =
                      current.length === paneCount
                        ? [...current]
                        : Array.from({ length: paneCount }, () => 1 / Math.max(1, paneCount));
                    const left = next[index] ?? 0.5;
                    const right = next[index + 1] ?? 0.5;
                    const combined = left + right;
                    const minFraction = Math.min(MIN_PANE_FRACTION, combined / 2);
                    const nextLeft = Math.min(
                      combined - minFraction,
                      Math.max(minFraction, left + delta),
                    );
                    next[index] = nextLeft;
                    next[index + 1] = combined - nextLeft;
                    return next;
                  });
                }}
                className="group relative z-10 w-1 shrink-0 cursor-col-resize bg-border/60 transition-colors hover:bg-primary/50 focus-visible:bg-primary/60 focus-visible:outline-none"
              />
            ) : null}
          </Fragment>
        );
      })}
    </div>
  );
}

import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import type { ComponentProps } from "react";

import { cn } from "~/lib/utils";

/**
 * The slots one pane of the Home hub is built from. A pane is a column with a
 * fixed header and a body that scrolls on its own, so the three panes never
 * share a scroll position.
 */
function Root({ className, ...props }: ComponentProps<"section">) {
  return (
    <section
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col bg-background", className)}
      {...props}
    />
  );
}

function Header({ className, ...props }: ComponentProps<"header">) {
  return (
    <header
      className={cn(
        "flex h-11 shrink-0 items-center gap-2 border-b border-border/60 ps-4 pe-2",
        className,
      )}
      {...props}
    />
  );
}

function Title({ className, ...props }: ComponentProps<"h2">) {
  return (
    <h2
      className={cn(
        "flex min-w-0 items-center gap-2 truncate text-sm font-medium text-foreground [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

function Actions({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("ms-auto flex shrink-0 items-center gap-1", className)} {...props} />;
}

/** A strip under the header that stays put while the body scrolls: a search field, a picker. */
function Toolbar({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn("flex shrink-0 items-center gap-2 border-b border-border/60 p-2", className)}
      {...props}
    />
  );
}

function Body({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain", className)}
      {...props}
    />
  );
}

function Section({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("flex flex-col gap-0.5 p-2", className)} {...props} />;
}

function SectionLabel({ className, ...props }: ComponentProps<"h3">) {
  return (
    <h3
      className={cn(
        "flex items-center gap-2 px-2 pb-1 text-2xs font-medium tracking-wide text-muted-foreground uppercase",
        className,
      )}
      {...props}
    />
  );
}

/** One line that opens something. Pass the link or button it is as `render`. */
function Row({ className, render, ...props }: useRender.ComponentProps<"div">) {
  return useRender({
    defaultTagName: "div",
    render,
    props: mergeProps<"div">(
      {
        className: cn(
          "flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm text-foreground outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring",
          className,
        ),
      },
      props,
    ),
  });
}

function RowText({ className, ...props }: ComponentProps<"span">) {
  return <span className={cn("flex min-w-0 flex-1 flex-col", className)} {...props} />;
}

function RowTitle({ className, ...props }: ComponentProps<"span">) {
  return <span className={cn("truncate", className)} {...props} />;
}

function RowDetail({ className, ...props }: ComponentProps<"span">) {
  return <span className={cn("truncate text-xs text-muted-foreground", className)} {...props} />;
}

function RowMeta({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      className={cn("shrink-0 text-xs text-muted-foreground tabular-nums", className)}
      {...props}
    />
  );
}

/** A sentence in place of content: nothing yet, still loading, or what went wrong. */
function Notice({
  className,
  tone = "muted",
  ...props
}: ComponentProps<"p"> & { readonly tone?: "muted" | "error" }) {
  return (
    <p
      className={cn(
        "px-4 py-3 text-xs",
        tone === "error" ? "text-destructive-foreground" : "text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

export const BaseHomePane = {
  Root,
  Header,
  Title,
  Actions,
  Toolbar,
  Body,
  Section,
  SectionLabel,
  Row,
  RowText,
  RowTitle,
  RowDetail,
  RowMeta,
  Notice,
};

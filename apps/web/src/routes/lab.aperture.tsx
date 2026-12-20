import { createFileRoute, redirect } from "@tanstack/react-router";

import { IS_BASE_PRODUCT } from "../baseProduct";
import { ApertureLabPage } from "../components/base/ApertureLabPage";

export const Route = createFileRoute("/lab/aperture")({
  beforeLoad: ({ context }) => {
    if (!IS_BASE_PRODUCT) throw redirect({ to: "/", replace: true });
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    )
      throw redirect({ to: "/pair", replace: true });
  },
  component: ApertureLabPage,
});

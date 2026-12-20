import { Link, useLocation } from "@tanstack/react-router";
import { FlaskConicalIcon, HouseIcon, LibraryBigIcon } from "lucide-react";

import { useHasApertureLabEnabled } from "../../state/baseSurfaces";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "../ui/sidebar";
import { SidebarGpuStatus } from "./SidebarGpuStatus";
import { SidebarSuCredits } from "./SidebarSuCredits";
import { SidebarUsageLimits } from "./SidebarUsageLimits";

type BaseDestination = "home" | "library" | "lab";

function destinationOf(pathname: string): BaseDestination | null {
  if (pathname === "/") return "home";
  const section = pathname.split("/")[1];
  if (section === "library" || section === "notes" || section === "vault") return "library";
  if (section === "lab") return "lab";
  return null;
}

function SidebarBaseNavigation() {
  const { isMobile, setOpenMobile } = useSidebar();
  const active = useLocation({ select: (location) => destinationOf(location.pathname) });
  const showLab = useHasApertureLabEnabled() || active === "lab";
  const destinations = [
    { id: "home", to: "/", label: "Home", Icon: HouseIcon },
    { id: "library", to: "/library", label: "Library", Icon: LibraryBigIcon },
    ...(showLab
      ? ([{ id: "lab", to: "/lab/aperture", label: "Lab", Icon: FlaskConicalIcon }] as const)
      : []),
  ] as const;

  return (
    <nav aria-label="Base">
      <SidebarMenu className="flex-row">
        {destinations.map(({ id, to, label, Icon }) => (
          <SidebarMenuItem className="min-w-0 flex-1" key={id}>
            <SidebarMenuButton
              className="justify-center"
              isActive={active === id}
              onClick={() => {
                if (isMobile) setOpenMobile(false);
              }}
              render={<Link aria-current={active === id ? "location" : undefined} to={to} />}
            >
              <Icon aria-hidden />
              <span>{label}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        ))}
      </SidebarMenu>
    </nav>
  );
}

/** GPU availability, usage limits, and SU credits; each line is absent while it has nothing to show. */
function SidebarBaseStatus() {
  return (
    <div className="flex flex-col gap-1 px-1 empty:hidden" data-t3-part="base-status">
      <SidebarGpuStatus />
      <SidebarUsageLimits />
      <SidebarSuCredits />
    </div>
  );
}

/**
 * What the Base profile adds above the thread list: where to go, then how the
 * cluster and the provider accounts are doing. The settings sidebar is a
 * different list under the same header, and shows neither.
 */
export function SidebarBaseTop() {
  const onSettings = useLocation({
    select: (location) =>
      location.pathname === "/settings" || location.pathname.startsWith("/settings/"),
  });
  if (onSettings) return null;
  return (
    // Lifted above the stage backdrop, whose fade bleeds below the header.
    <div
      className="relative z-[1] flex shrink-0 flex-col gap-1.5 px-2 pb-1.5"
      data-t3-surface="base-sidebar-top"
    >
      <SidebarBaseNavigation />
      <SidebarBaseStatus />
    </div>
  );
}

import { CommonActions, StackActions, type NavigationState } from "@react-navigation/native";

/**
 * The stack action that shows a Base detail screen (a vault note, a note, the
 * notes library) chosen from Home.
 *
 * A compact layout drills in, so the back stack returns to Home. Beside a
 * persistent primary column the detail column holds one destination: choosing
 * another of the same kind updates it in place, and choosing over a different
 * screen replaces that screen, as selecting a thread does.
 */
export function createBaseDetailNavigationAction(input: {
  readonly state: Pick<NavigationState, "index" | "routes">;
  readonly usesSplitView: boolean;
  /** A route UIKit is still popping; reusing it would lose this selection with it. */
  readonly dismissingRouteKey: string | null;
  readonly name: string;
  readonly params: object;
}) {
  const currentRoute = input.state.routes[input.state.index];
  if (input.dismissingRouteKey !== null && currentRoute?.key === input.dismissingRouteKey) {
    return StackActions.push(input.name, input.params);
  }
  if (
    input.usesSplitView &&
    currentRoute !== undefined &&
    currentRoute.name !== "Home" &&
    currentRoute.name !== input.name
  ) {
    return StackActions.replace(input.name, input.params);
  }
  return CommonActions.navigate(input.name, input.params);
}

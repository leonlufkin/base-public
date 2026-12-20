import * as Console from "effect/Console";
import { Command } from "effect/cli";

export const bannerCommand = Command.make("banner").pipe(
  Command.withDescription("Display the Code runtime and project link."),
  Command.withHandler(() =>
    Console.log(
      `Base · Node ${process.version} · ${process.platform}/${process.arch}\nhttps://github.com/leonlufkin/base-public`,
    ),
  ),
);

import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { HttpRouter } from "effect/http";
import * as Layer from "effect/Layer";
import { McpProtocol, McpServer } from "effect/ai";

import * as McpHttpServer from "../../McpHttpServer.ts";
import * as CouncilHandlers from "./handlers.ts";
import { CouncilToolkit } from "./tools.ts";

it.effect("registers every CouncilToolkit MCP tool with valid object-root parameter schemas", () =>
  Effect.scoped(
    Layer.build(
      McpHttpServer.toolkitRegistration(CouncilToolkit, CouncilHandlers.layer).pipe(
        Layer.provide(
          McpServer.layerHttp({
            name: "test",
            version: "1.0.0",
            path: "/mcp",
            protocols: [McpProtocol.v2025_06_18],
          }).pipe(Layer.provide(HttpRouter.layer)),
        ),
      ),
    ).pipe(
      Effect.map(() => {
        expect(Object.keys(CouncilToolkit.tools)).toContain("council_list");
        expect(Object.keys(CouncilToolkit.tools)).toContain("council_consolidate");
      }),
    ),
  ),
);

import { defineConfig } from "astro/config";

export default defineConfig({
  site: process.env.BASE_MARKETING_ORIGIN,
  server: {
    port: Number(process.env.PORT ?? 4173),
  },
});

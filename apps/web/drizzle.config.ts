import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  schema: "./lib/server/flight-history/schema.ts",
  out: "./drizzle",
});

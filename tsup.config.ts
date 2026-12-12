import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    "client/index": "src/client/index.ts",
    "react/index": "src/react/index.tsx",
    "next/index": "src/next/index.ts",
    "authjs/index": "src/authjs/index.ts",
    "better-auth/index": "src/better-auth/index.ts",
  },
  format: ["esm", "cjs"],
  dts: true,
  clean: true,
  external: ["react", "next", "next/headers"],
});

import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    env: {
      EMBEDDING_PROVIDER: "hash",
      GEMINI_API_KEY: "",
      GEMINI_GENERATION_MODEL: "",
    },
  },
});

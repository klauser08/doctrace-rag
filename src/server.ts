import { api } from "./api.ts";
const app = api();
if (process.argv.includes("--dev")) {
  const { createServer } = await import("vite");
  app.use(
    (
      await createServer({
        root: "frontend",
        server: { middlewareMode: true, hmr: false },
      })
    ).middlewares,
  );
} else app.use((await import("express")).default.static("dist/web"));
app.listen(3210, "127.0.0.1", () => console.log("http://127.0.0.1:3210"));

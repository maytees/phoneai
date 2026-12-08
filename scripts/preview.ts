// Live preview of the overlay in a browser, driven by the demo bridge (no Electron, no API calls).
// Keys in the page: c = new screenshot, m = next model, e = failed request, n = toggle notices.
import overlay from "../src/renderer/index.html";

const server = Bun.serve({
  port: Number(process.env.PORT ?? 4590),
  routes: { "/": overlay },
  development: { hmr: true, console: true },
});

console.log(`Overlay preview: ${server.url}`);

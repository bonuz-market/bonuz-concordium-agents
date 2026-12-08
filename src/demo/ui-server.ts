/**
 * Serves viewer/ and streams the live demo to it over Server-Sent Events.
 * POST /start runs the demo once; late clients get the events so far replayed.
 * Binds to 127.0.0.1 only.
 */
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { join, normalize } from "node:path";
import { runDemo, type DemoEvent } from "./run.js";

const ROOT = join(process.cwd(), "viewer");
const TYPES: Record<string, string> = { html: "text/html", css: "text/css", js: "text/javascript", svg: "image/svg+xml", png: "image/png" };

export function startUi(opts: { port: number; skipBonuz?: boolean; pauseMs?: number; onDone?: (run: Awaited<ReturnType<typeof runDemo>>) => void }): Promise<Server> {
  const sent: DemoEvent[] = [];
  const clients = new Set<ServerResponse>();
  let running = false;
  const push = (e: DemoEvent) => {
    sent.push(e);
    for (const c of clients) c.write(`data: ${JSON.stringify(e, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}\n\n`);
  };
  const server = createServer(async (req, res) => {
    const self = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    // Local tool: refuse other hosts (DNS rebinding) and cross-site posts.
    if (req.headers.host !== self || (req.headers.origin && req.headers.origin !== `http://${self}`)) {
      res.writeHead(403).end();
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      for (const e of sent) res.write(`data: ${JSON.stringify(e)}\n\n`);
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }
    if (url.pathname === "/start" && req.method === "POST") {
      if (!running) {
        running = true;
        runDemo({ skipBonuz: opts.skipBonuz, pauseMs: opts.pauseMs ?? 3500, onEvent: push })
          .then((run) => {
            push({ at: new Date().toISOString(), type: "done" });
            opts.onDone?.(run);
          })
          .catch((e) => push({ at: new Date().toISOString(), type: "error", message: (e as Error).message }));
      }
      res.writeHead(202).end();
      return;
    }
    const rel = normalize(url.pathname === "/" ? "index.html" : url.pathname.slice(1));
    if (rel.startsWith("..")) return void res.writeHead(400).end();
    try {
      const body = await readFile(join(ROOT, rel));
      res.writeHead(200, { "content-type": TYPES[rel.split(".").pop() ?? ""] ?? "application/octet-stream" }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((resolve) => server.listen(opts.port, "127.0.0.1", () => resolve(server)));
}

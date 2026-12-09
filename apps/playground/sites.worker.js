/**
 * Freebuff Sites entrypoint for the static playground.
 *
 * `dist/` is uploaded as assets and `spa: true` serves `index.html` for paths
 * that are not files. Two rules sit in front of that:
 *  - a missing hashed asset is a 404, not the HTML shell with a 200;
 *  - everything under `/assets/` is fingerprinted by Vite, so cache it for a year.
 */
const IMMUTABLE = "public, max-age=31536000, immutable";
const HAS_EXTENSION = /\.[a-z0-9]+$/i;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const response = await env.ASSETS.fetch(request);

    if (
      HAS_EXTENSION.test(url.pathname) &&
      response.headers.get("content-type")?.includes("text/html")
    ) {
      return new Response("Not found", {
        status: 404,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    if (url.pathname.startsWith("/assets/") && response.ok) {
      const headers = new Headers(response.headers);
      headers.set("cache-control", IMMUTABLE);
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }

    return response;
  },
};

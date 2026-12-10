// A simple in-memory rate limiter (fixed time window).
//
// Used twice on /ask:
//   * before authentication, per IP address: slows down key-guessing attacks
//   * after authentication, per API key: stops one user flooding the system
//
// Limits are per server process. If you run several copies behind a load
// balancer, use a shared store such as Redis instead (not needed here).

const { sendError } = require("./errorHandler");

function rateLimit({ windowMs = 60000, max, keyFor, now = Date.now }) {
  const windows = new Map(); // key -> { count, resetAt }

  return function limit(req, res, next) {
    const time = now();

    // Housekeeping so the map cannot grow forever.
    if (windows.size > 10000) {
      for (const [key, entry] of windows) if (entry.resetAt <= time) windows.delete(key);
    }

    const key = keyFor(req);
    let entry = windows.get(key);
    if (!entry || entry.resetAt <= time) {
      entry = { count: 0, resetAt: time + windowMs };
      windows.set(key, entry);
    }
    entry.count += 1;

    if (entry.count > max) {
      res.set("Retry-After", String(Math.max(1, Math.ceil((entry.resetAt - time) / 1000))));
      return sendError(res, 429, "rate_limited", "Too many requests. Please try again later.");
    }
    return next();
  };
}

module.exports = { rateLimit };

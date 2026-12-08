// Live updates to every open browser tab, using Server-Sent Events (a long-lived GET request the
// server writes lines to). The page listens on /api/events.
//
// Event types:
//   threads   { account, threads }            an account's inbox list changed
//   notify    { account, accountName, peer, username, body }   a new message arrived
//   lead      { account, peer, lead }         the AI's state for one chat changed
//   account   { account }                     an account's status changed (logged out, jobs, ...)
//   transfer  { account, peer, text, done, error }   progress of a manual "Send coins"

const clients = new Set();

export function addClient(res) {
    res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no", // stop proxies from holding the stream back
    });
    res.write("retry: 3000\n\n");
    clients.add(res);
    // A comment line every 25s keeps proxies (Render, Railway) from closing an idle stream.
    const keepAlive = setInterval(() => res.write(": ping\n\n"), 25_000);
    res.on("close", () => {
        clearInterval(keepAlive);
        clients.delete(res);
    });
}

export function broadcast(type, data) {
    const line = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) res.write(line);
}

// Close every stream (used when logging out of the website).
export function closeAll() {
    for (const res of clients) res.end();
    clients.clear();
}

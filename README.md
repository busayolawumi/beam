# Beam

Peer-to-peer file sender. Files go straight from one browser to another over WebRTC and are never stored on a server.

- `src/`: the Next.js web app
- `signal/`: the Cloudflare Worker that introduces the two browsers (signaling only)

## Scripts

App, from the project root:

```bash
npm run dev
npm run lint
npm run typecheck
npm run build
```

Signaling Worker, from `signal/`:

```bash
npm run dev
npm run lint
npm run typecheck
npm run build
```
